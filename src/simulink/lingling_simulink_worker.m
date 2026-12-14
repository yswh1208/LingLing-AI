function lingling_simulink_worker(queueDir, blocksFile)
% Private queue worker. Only installed, explicitly listed library blocks are used.
% Requests are JSON data, never MATLAB commands. No simulation or save_system.
if ~exist(queueDir,'dir'), mkdir(queueDir); end
library = jsondecode(fileread(blocksFile));
load_system('simulink');
available = false(numel(library),1);
for k=1:numel(library)
    try
        get_param(library(k).source,'Handle');
        verifiedParams={};
        for p=1:numel(library(k).params)
            try
                get_param(library(k).source,library(k).params{p});
                verifiedParams{end+1}=library(k).params{p}; %#ok<AGROW>
            catch
            end
        end
        library(k).params=verifiedParams;
        available(k)=true;
    catch
    end
end
library=library(available);
writejson(fullfile(queueDir,'catalog.json'),struct('release',version('-release'),'blocks',library));
lastJob=tic;
beat=tic;
while toc(lastJob)<3600
    if toc(beat)>3 || ~exist(fullfile(queueDir,'ready.json'),'file')
        writejson(fullfile(queueDir,'ready.json'),struct('pid',feature('getpid'),'release',version('-release'),'at',posixtime(datetime('now','TimeZone','UTC'))));
        beat=tic;
    end
    jobs=dir(fullfile(queueDir,'*.request.json'));
    if isempty(jobs), pause(0.15); continue; end
    for j=1:numel(jobs)
        file=fullfile(queueDir,jobs(j).name);
        resultFile=strrep(file,'.request.json','.result.json');
        model='';
        try
            request=jsondecode(fileread(file));
            delete(file);
            t=tic;
            assert(isfield(request,'id') && ~isempty(regexp(request.id,'^[a-f0-9-]{36}$','once')),'Invalid job ID');
            model=['ll_fig_' strrep(request.id,'-','')];
            new_system(model);
            cleanup=onCleanup(@() closemodel(model));
            set_param(model,'ScreenColor','white','PaperPositionMode','auto','HideAutomaticNames','off');
            if isfield(request,'title') && ~isempty(request.title)
                note=Simulink.Annotation(model,request.title);
                note.Position=[30 10 600 40];
                note.FontSize=14;
                note.Interpreter='off';
            end
            handles=containers.Map('KeyType','char','ValueType','double');
            used=cell(numel(request.blocks),1);
            for b=1:numel(request.blocks)
                block=request.blocks(b);
                idx=find(strcmp({library.source},block.source),1);
                assert(~isempty(idx),'Module is not in the local approved library: %s',block.source);
                assert(~isempty(regexp(block.id,'^[A-Za-z][A-Za-z0-9_]{0,39}$','once')),'Invalid block ID');
                handle=add_block(block.source,[model '/' block.id]);
                handles(block.id)=handle;
                set_param(handle,'FontName','Arial','FontSize','10','ShowName','on','HideAutomaticName','off');
                if endsWith(block.source,'/Sum'), set_param(handle,'NamePlacement','alternate'); end
                if isfield(block,'params') && isstruct(block.params)
                    names=fieldnames(block.params);
                    for p=1:numel(names)
                        assert(any(strcmp(library(idx).params,names{p})),'Unapproved block parameter');
                        set_param(handle,names{p},char(string(block.params.(names{p}))));
                    end
                end
                if isfield(block,'position') && numel(block.position)==4
                    set_param(handle,'Position',double(block.position(:)'));
                else
                    original=get_param(handle,'Position');
                    sz=original(3:4)-original(1:2);
                    if contains(block.source,'Transfer Fcn'), sz=max(sz,[180 70]); end
                    corner=[50+240*(b-1) 130];
                    set_param(handle,'Position',[corner corner+sz]);
                end
                if isfield(block,'orientation') && ~isempty(block.orientation)
                    set_param(handle,'Orientation',block.orientation);
                end
                if isfield(block,'label') && ~isempty(block.label)
                    set_param(handle,'Name',block.label);
                end
                used{b}=struct('id',block.id,'name',get_param(handle,'Name'),'source',block.source,'parameters',block.params);
            end
            if request.autoLayout
                columns=[request.blocks.layoutColumn];
                widths=zeros(1,max(columns)+1);
                for b=1:numel(request.blocks)
                    pos=get_param(handles(request.blocks(b).id),'Position');
                    widths(columns(b)+1)=max(widths(columns(b)+1),pos(3)-pos(1));
                end
                offsets=[50 50+cumsum(widths(1:end-1)+100)];
                for b=1:numel(request.blocks)
                    block=request.blocks(b);handle=handles(block.id);
                    pos=get_param(handle,'Position');sz=pos(3:4)-pos(1:2);
                    corner=[offsets(block.layoutColumn+1) 130+150*block.layoutRow+(80-sz(2))/2];
                    set_param(handle,'Position',[corner corner+sz]);
                end
            end
            for l=1:numel(request.lines)
                line=request.lines(l);
                src=regexp(line.from,'^([A-Za-z][A-Za-z0-9_]*)/([1-9][0-9]*)$','tokens','once');
                dst=regexp(line.to,'^([A-Za-z][A-Za-z0-9_]*)/([1-9][0-9]*)$','tokens','once');
                assert(~isempty(src)&&~isempty(dst),'Invalid port reference');
                sp=get_param(handles(src{1}),'PortHandles');
                dp=get_param(handles(dst{1}),'PortHandles');
                ph=add_line(model,sp.Outport(str2double(src{2})),dp.Inport(str2double(dst{2})),'autorouting','on');
                if isfield(line,'label') && ~isempty(line.label), set_param(ph,'Name',line.label); end
            end
            if exist('note','var') && isvalid(note)
                allPositions=cell2mat(cellfun(@(h)get_param(h,'Position'),values(handles),'UniformOutput',false)');
                top=min(allPositions(:,2));left=min(allPositions(:,1));
                note.Position=[left top-60 left+700 top-25];
            end
            % Resolve the block icon expressions and parameter displays without simulating.
            set_param(model,'SimulationCommand','update');
            open_system(model);
            set_param(model,'ZoomFactor','FitSystem');
            drawnow;
            % Native Simulink icons, parameter displays, and connectors are rendered here.
            print(['-s' model],'-dpng','-r160',request.output);
            result=struct('ok',true,'id',request.id,'release',version('-release'),'renderSeconds',toc(t),'path',request.output,'blocks',{used},'simulationRun',false,'modelSaved',false);
            clear cleanup;
            model='';
        catch err
            closemodel(model);
            result=struct('ok',false,'error',err.message,'identifier',err.identifier);
        end
        writejson(resultFile,result);
        lastJob=tic;
    end
end
if exist(fullfile(queueDir,'ready.json'),'file'), delete(fullfile(queueDir,'ready.json')); end
end

function writejson(file,value)
tmp=[file '.tmp'];
fid=fopen(tmp,'w','n','UTF-8');
assert(fid>=0,'Cannot write worker status');
fprintf(fid,'%s',jsonencode(value));
fclose(fid);
movefile(tmp,file,'f');
end

function closemodel(model)
if ~isempty(model) && bdIsLoaded(model), close_system(model,0); end
end
