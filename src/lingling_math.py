"""Deterministic checks for small polynomial exercises. Never evaluate input as code."""
import ast
import re


def polynomial(text, var):
    import sympy as sp
    text=text.replace('²','^2').replace('³','^3').replace('^','**')
    if not re.fullmatch(r'[0-9()+*/. \-'+var+r']{1,82}',text) or re.search(r'\d{9}',text):
        raise ValueError()
    if re.search(r'/\s*[\d.]+\s*['+var+r'(]',text):
        raise ValueError()  # 1/2x can mean either x/2 or 1/(2x).
    text=re.sub(r'(?<=[\d)])(?=['+var+r'(])','*',text.strip())
    z=sp.Symbol(var)
    tree=ast.parse(text,mode='eval')
    if sum(1 for _ in ast.walk(tree))>64:
        raise ValueError()
    def parse(node):
        if isinstance(node,ast.Name) and node.id==var:
            return z
        if isinstance(node,ast.Constant) and type(node.value) in (int,float):
            return sp.Rational(str(node.value))
        if isinstance(node,ast.UnaryOp) and isinstance(node.op,(ast.UAdd,ast.USub)):
            return (-1 if isinstance(node.op,ast.USub) else 1)*parse(node.operand)
        if not isinstance(node,ast.BinOp):
            raise ValueError()
        a,b=parse(node.left),parse(node.right)
        if isinstance(node.op,ast.Add): out=a+b
        elif isinstance(node.op,ast.Sub): out=a-b
        elif isinstance(node.op,ast.Mult): out=a*b
        elif isinstance(node.op,ast.Div) and b.is_number and b!=0: out=a/b
        elif isinstance(node.op,ast.Pow) and isinstance(node.right,ast.Constant) and b.is_Integer and 1<=b<=6: out=a**int(b)
        else: raise ValueError()
        p=sp.Poly(out,z)
        if p.degree()>6 or any(len(str(c))>48 for c in p.all_coeffs()):
            raise ValueError()
        return p.as_expr()
    return parse(tree.body)


def verify(query):
    q=str(query).strip().translate(str.maketrans('（）＝−×÷：','()=-*/:')).rstrip('。?？')
    if len(q)>170 or not re.search(r'[xs]',q) or not re.search('求导|导数|不定积分|=|闭环',q):
        return ''
    import sympy as sp
    fmt=lambda v:str(v).replace('**','^')
    x,s=sp.symbols('x s')
    try:
        m=re.fullmatch(r'(?:求导|求导数|不定积分|求不定积分)[: ]*(?:y=|f\(x\)=)?(.+)',q)
        if m:
            f=polynomial(m[1],'x')
            if '积分' in q:
                g=sp.integrate(f,x)
                if sp.expand(sp.diff(g,x)-f)==0:
                    return f'{fmt(f)} 的一个原函数为 {fmt(g)}，不定积分另加 C。求导回代相符。'
            else:
                return f'd/dx ({fmt(f)}) = {fmt(sp.diff(f,x))}，按幂次逐项核算。'
        m=re.fullmatch(r'单位负反馈[，, ]*(?:开环)?G\(s\)\s*=\s*(.+?)/(\(.+\))[，, ]*求闭环(?:传递函数)?',q)
        if m:
            n,d=polynomial(m[1],'s'),polynomial(m[2],'s')
            if d==0 or d+n==0 or '/' in m[1]: return ''
            t=sp.cancel(n/(d+n))
            return f'单位负反馈，G=({fmt(n)})/({fmt(d)})，T=G/(1+G)={fmt(t)}，闭环特征多项式 {fmt(sp.expand(d+n))}。'
        m=re.fullmatch(r'(?:(?:请|帮我)?(?:解方程|解一下|解|验算|求解|讲一下这道题|讲讲这道题)[: ]*)?([^=]+)=([^=]+)',q)
        if not m:return ''
        a,b=polynomial(m[1],'x'),polynomial(m[2],'x')
        p=sp.Poly(a-b,x)
        if p.degree() not in (1,2):return ''
        roots=sp.roots(p)
        if sum(roots.values())!=p.degree() or any(sp.simplify(p.eval(r))!=0 for r in roots):return ''
        detail=''
        if p.degree()==2:
            delta=sp.discriminant(p)
            detail=f'判别式 Δ={delta}。'+('实数范围无解。' if delta<0 else '')
        ans='，'.join('x='+fmt(r)+('（二重根）' if k==2 else '') for r,k in roots.items())
        return f'移项得 {fmt(p.as_expr())}=0。{detail}{ans}，逐根代回左右相等。'
    except (ValueError,TypeError,OverflowError,SyntaxError,ArithmeticError,sp.PolynomialError):
        return ''
