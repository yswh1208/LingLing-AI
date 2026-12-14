import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

// true = this instance; false = another process / no process; null = cannot verify.
export function classifyBridgeProcess(info, script, lockMtime = 0) {
  if (!info) return false;
  if (!/^node(?:\.exe)?$/i.test(String(info.name || ''))) return false;
  if (!info.commandLine) return null;
  const args = String(info.commandLine).match(/"[^"]*"|[^\s]+/g) || [];
  const normalize = value => String(value).replace(/^"|"$/g, '').replace(/\\/g, '/').toLowerCase();
  if (!args.slice(1).some(arg => normalize(arg) === normalize(script))) return false;
  if (lockMtime && info.createdAt && info.createdAt > lockMtime + 2000) return false;
  return true;
}

export function inspectBridgeProcess(pid, root, lockMtime = 0) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  const script = path.resolve(root, 'src/bridge.js');
  try {
    if (process.platform === 'win32') {
      const command = `Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}' | Select-Object Name,CommandLine,@{n='createdAt';e={[DateTimeOffset]::new($_.CreationDate).ToUnixTimeMilliseconds()}} | ConvertTo-Json -Compress`;
      const output = execFileSync('powershell.exe', ['-NoProfile', '-Command', command], {
        encoding: 'utf8', windowsHide: true, timeout: 10000, stdio: ['ignore', 'pipe', 'pipe']
      }).trim().replace(/^\uFEFF/, '');
      if (!output) return false;
      const info = JSON.parse(output);
      return classifyBridgeProcess({ name: info.Name, commandLine: info.CommandLine, createdAt: info.createdAt }, script, lockMtime);
    }
    const args = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean);
    return args.some(arg => path.resolve(arg) === script);
  } catch (error) {
    if (error?.code === 'ENOENT' && process.platform !== 'win32') return false;
    return null;
  }
}
