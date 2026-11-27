/* Runner pages for Python (Pyodide) and Flash (Ruffle). Ported from the Apps Script backend. */
var PYODIDE_VERSION = '0.29.4';

var PYTHON_BOOTSTRAP = `
import ast, asyncio, builtins, inspect, sys
from js import xz_ask
from pyodide.ffi import can_run_sync, run_sync

def _xz_asyncio_run(coro, **kw):
    return asyncio.ensure_future(coro)
asyncio.run = _xz_asyncio_run

def _xz_show(prompt):
    if prompt:
        sys.stdout.write(prompt)
        sys.stdout.flush()

async def _xz_input(prompt=''):
    prompt = str(prompt)
    _xz_show(prompt)
    return str(await xz_ask(prompt))

async def _xz_maybe(v):
    if inspect.isawaitable(v):
        return await v
    return v

if can_run_sync():
    _xz_mode = 'sync'
    def _xz_sync_input(prompt=''):
        prompt = str(prompt)
        _xz_show(prompt)
        return str(run_sync(xz_ask(prompt)))
    builtins.input = _xz_sync_input
else:
    _xz_mode = 'ast'

def _xz_called_name(call):
    f = call.func
    if isinstance(f, ast.Name):
        return f.id
    if isinstance(f, ast.Attribute):
        return f.attr
    return None

def _xz_is_dunder(n):
    return n.startswith('__') and n.endswith('__')

def _xz_own_nodes(fn):
    stack = list(fn.body)
    while stack:
        n = stack.pop()
        yield n
        for c in ast.iter_child_nodes(n):
            if isinstance(c, (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda, ast.ClassDef)):
                continue
            stack.append(c)

def _xz_transform(src):
    tree = ast.parse(src)
    funcs = {}
    for n in ast.walk(tree):
        if isinstance(n, ast.FunctionDef):
            funcs.setdefault(n.name, []).append(n)
    need = set(['input'])
    changed = True
    while changed:
        changed = False
        for name, defs in funcs.items():
            if name in need or _xz_is_dunder(name):
                continue
            for fn in defs:
                if any(isinstance(c, ast.Call) and _xz_called_name(c) in need for c in _xz_own_nodes(fn)):
                    need.add(name)
                    changed = True
                    break

    class T(ast.NodeTransformer):
        def __init__(self):
            self.stack = []
        def _in_async(self):
            return (not self.stack) or self.stack[-1]
        def visit_FunctionDef(self, node):
            make = node.name in need and not _xz_is_dunder(node.name)
            self.stack.append(bool(make))
            self.generic_visit(node)
            self.stack.pop()
            if not make:
                return node
            new = ast.AsyncFunctionDef(name=node.name, args=node.args, body=node.body,
                                       decorator_list=node.decorator_list, returns=node.returns,
                                       type_comment=None, type_params=getattr(node, 'type_params', []))
            return ast.copy_location(new, node)
        def visit_AsyncFunctionDef(self, node):
            self.stack.append(True)
            self.generic_visit(node)
            self.stack.pop()
            return node
        def visit_Lambda(self, node):
            self.stack.append(False)
            self.generic_visit(node)
            self.stack.pop()
            return node
        def visit_ClassDef(self, node):
            self.stack.append(False)
            self.generic_visit(node)
            self.stack.pop()
            return node
        def visit_Call(self, node):
            self.generic_visit(node)
            name = _xz_called_name(node)
            if name in need and self._in_async():
                if name == 'input' and isinstance(node.func, ast.Name):
                    inner = ast.Call(func=ast.Name(id='_xz_input', ctx=ast.Load()),
                                     args=node.args, keywords=node.keywords)
                else:
                    inner = ast.Call(func=ast.Name(id='_xz_maybe', ctx=ast.Load()),
                                     args=[node], keywords=[])
                return ast.copy_location(ast.Await(value=inner), node)
            return node

    tree = T().visit(tree)
    ast.fix_missing_locations(tree)
    return tree

async def _xz_run_transformed(src):
    import __main__
    tree = _xz_transform(src)
    code = compile(tree, 'game.py', 'exec', flags=ast.PyCF_ALLOW_TOP_LEVEL_AWAIT)
    result = eval(code, __main__.__dict__)
    if inspect.iscoroutine(result):
        await result
`;

var PYTHON_RUNNER_TEMPLATE = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>__TITLE__</title>
<style>
  [hidden] { display: none !important; }
  html, body { margin: 0; background: #14121f; color: #f3f0fa; font-family: system-ui, -apple-system, sans-serif; }
  body { min-height: 100vh; padding: 56px 16px 24px; display: flex; flex-direction: column; align-items: center; gap: 12px; box-sizing: border-box; }
  h1 { margin: 0; font-size: 22px; }
  #status { color: #9d97b8; font-size: 14px; min-height: 1.2em; }
  #canvas { max-width: 100%; background: #000; border-radius: 8px; outline: none; }
  .console { box-sizing: border-box; width: min(100%, 860px); display: flex; flex-direction: column; }
  #out { box-sizing: border-box; height: 260px; overflow: auto; margin: 0; padding: 12px; background: #0c0b14; border-radius: 10px 10px 0 0; color: #d9f5e4; font: 14px/1.4 ui-monospace, monospace; white-space: pre-wrap; overflow-wrap: anywhere; }
  #out .err { color: #ff8fa3; }
  #inrow { display: flex; gap: 8px; padding: 8px; background: #1f1c30; border-radius: 0 0 10px 10px; border: 2px solid #ff4f9a; border-top-width: 2px; }
  #inbox { flex: 1; min-width: 0; padding: 10px 12px; border-radius: 8px; border: 2px solid #2a2642; background: #0c0b14; color: #f3f0fa; font: 16px ui-monospace, monospace; }
  #inbox:focus { outline: 2px solid #ff4f9a; outline-offset: 1px; }
  #insend { padding: 10px 16px; border-radius: 8px; border: 0; background: #ff4f9a; color: #14121f; font: 800 15px system-ui, sans-serif; cursor: pointer; }
</style>
</head>
<body>
<h1>__TITLE__</h1>
<div id="status" role="status">Starting…</div>
<canvas id="canvas" tabindex="0"></canvas>
<div class="console">
  <pre id="out" aria-label="Program output"></pre>
  <div id="inrow" hidden>
    <input id="inbox" type="text" autocomplete="off" spellcheck="false" placeholder="Type your answer, then press Enter" aria-label="Program input">
    <button id="insend" type="button">Send</button>
  </div>
</div>
<script src="__CDN__pyodide.js"></script>
<script>
(function () {
  var CODE = __CODE__;
  var BOOT = __BOOT__;
  var NL = String.fromCharCode(10);
  var out = document.getElementById('out');
  var statusEl = document.getElementById('status');
  var canvas = document.getElementById('canvas');
  var inrow = document.getElementById('inrow');
  var inbox = document.getElementById('inbox');
  var insend = document.getElementById('insend');
  var usesPygame = CODE.indexOf('pygame') !== -1;
  if (!usesPygame) canvas.style.display = 'none';

  function write(text, isErr) {
    var span = document.createElement('span');
    if (isErr) span.className = 'err';
    span.textContent = text;
    out.appendChild(span);
    out.scrollTop = out.scrollHeight;
  }
  function setStatus(t) { statusEl.textContent = t; }

  var waiting = null;
  function submitAnswer() {
    if (!waiting) return;
    var v = inbox.value;
    inbox.value = '';
    var done = waiting;
    waiting = null;
    inrow.hidden = true;
    write(v + NL);
    done(v);
  }
  insend.addEventListener('click', submitAnswer);
  inbox.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); submitAnswer(); }
  });
  window.xz_ask = function () {
    return new Promise(function (resolve) {
      waiting = resolve;
      inrow.hidden = false;
      inbox.focus();
    });
  };

  (async function () {
    try {
      if (typeof loadPyodide === 'undefined') {
        throw new Error('The Python runtime could not be downloaded.');
      }
      setStatus('Loading Python…');
      var pyodide = await loadPyodide({ indexURL: '__CDN__' });

      var outDec = new TextDecoder();
      var errDec = new TextDecoder();
      pyodide.setStdout({ write: function (b) { write(outDec.decode(b, { stream: true })); return b.length; } });
      pyodide.setStderr({ write: function (b) { write(errDec.decode(b, { stream: true }), true); return b.length; } });
      pyodide.setStdin({ stdin: function () {
        var v = window.prompt('The program is asking for input.');
        if (v === null) return undefined;
        write(v + NL);
        return v;
      } });

      setStatus('Loading packages…');
      await pyodide.loadPackagesFromImports(CODE);
      if (usesPygame && pyodide.canvas) pyodide.canvas.setCanvas2D(canvas);

      await pyodide.runPythonAsync(BOOT);
      var mode = pyodide.globals.get('_xz_mode');

      setStatus('Running');
      if (mode === 'ast') {
        pyodide.globals.set('_xz_src', CODE);
        await pyodide.runPythonAsync('await _xz_run_transformed(_xz_src)');
      } else {
        await pyodide.runPythonAsync(CODE);
      }
      setStatus('Finished');
    } catch (err) {
      write(String(err && err.message ? err.message : err) + NL, true);
      setStatus('Stopped');
    }
  })();
})();
</script>
</body>
</html>`;

var FLASH_RUNNER_TEMPLATE = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>__TITLE__</title>
<style>
  html, body { margin: 0; padding: 0; width: 100%; height: 100%; background: #14121f; color: #f3f0fa; overflow: hidden; font-family: system-ui, sans-serif; }
  #container { width: 100vw; height: 100vh; display: flex; align-items: center; justify-content: center; }
  ruffle-player { width: 100%; height: 100%; }
  #msg { position: fixed; top: 56px; left: 0; right: 0; text-align: center; color: #ff8fa3; }
</style>
<script src="https://cdn.jsdelivr.net/npm/@ruffle-rs/ruffle"></script>
</head>
<body>
<div id="container"></div>
<div id="msg"></div>
<script>
  window.addEventListener("DOMContentLoaded", function () {
    var msg = document.getElementById("msg");
    if (!window.RufflePlayer) { msg.textContent = "The Flash emulator (Ruffle) could not be downloaded."; return; }
    var player = window.RufflePlayer.newest().createPlayer();
    document.getElementById("container").appendChild(player);
    fetch(__SWF_URL__)
      .then(function (r) { if (!r.ok) throw new Error("Could not read the .swf file."); return r.arrayBuffer(); })
      .then(function (buf) { player.load({ data: buf }); })
      .catch(function (e) { msg.textContent = String(e && e.message ? e.message : e); });
  });
</script>
</body>
</html>`;

function escHtml(s) {
  return String(s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}
function jsonForScript(v) {
  return JSON.stringify(v).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}
function pythonRunnerHtml(name, code) {
  var cdn = 'https://cdn.jsdelivr.net/pyodide/v' + PYODIDE_VERSION + '/full/';
  return PYTHON_RUNNER_TEMPLATE
    .replace(/__CDN__/g, function () { return cdn; })
    .replace(/__TITLE__/g, function () { return escHtml(name); })
    .replace('__BOOT__', function () { return jsonForScript(PYTHON_BOOTSTRAP); })
    .replace('__CODE__', function () { return jsonForScript(code); });
}
function flashRunnerHtml(name, swfUrl) {
  return FLASH_RUNNER_TEMPLATE
    .replace(/__TITLE__/g, function () { return escHtml(name); })
    .replace('__SWF_URL__', function () { return jsonForScript(swfUrl); });
}
