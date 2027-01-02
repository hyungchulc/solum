// Optional real-WKWebView computed-style regression, no application launch or external network.
// A detached webview cannot acquire OS keyboard focus, so only the two state selectors are replaced by fixture
// attributes; declarations, specificity, selector cascade, :has() and the production CSS are otherwise unchanged.
// pnpm --filter @solum/desktop build
// swift scripts/focus-webkit.test.swift apps/desktop/dist/assets/index-*.css
import AppKit
import WebKit
import Foundation

let html = """
<!doctype html><html data-theme="light" data-accent="blue"><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>CSS_PLACEHOLDER</style><style>* { transition:none !important; }</style></head><body>
<label id="tags-label">Tags<input class="field" id="tags" value="fixture"></label>
<label id="password-label">Password<input class="field" id="password" type="password"></label>
<label id="search-label">Search<input class="field" id="search" type="search"></label>
<label id="number-label">Number<input class="field" id="number" type="number"></label>
<label id="date-label">Date<input class="field" id="date" type="date"></label>
<label id="select-label">Options<select class="field" id="select"><option>One</option></select></label>
<label id="textarea-label">Notes<textarea class="field" id="notes"></textarea></label>
<div class="settings-control"><input id="settings" aria-label="Settings"></div>
<button class="btn primary" id="button">Save</button>
<label id="checkbox-label"><input type="checkbox" id="checkbox" checked>Checked</label>
<label id="radio-label"><input type="radio" id="radio" checked>Radio</label>
<label id="file-label" class="btn">Choose file<input type="file" class="sr-only" id="file"></label>
<div id="composer" class="composer"><textarea id="compose"></textarea><button id="composer-button" class="icon">Tool</button></div>
<div id="palette" class="command-palette-input"><input id="command" aria-label="Search commands"></div>
<textarea class="quick-capture-text" id="quick"></textarea>
<div class="timeline-rail" id="timeline" tabindex="0"><span class="timeline-rail-now" id="timeline-now"></span></div>
<button class="source-row" id="home-nav" aria-current="page">Home</button>
<div class="settings-sidebar"><button role="tab" aria-selected="true" id="settings-nav">Appearance</button></div>
<div class="help-nav"><button aria-current="page" id="help-nav">Help</button></div>
<button class="memory-page-item" aria-current="page" id="memory-nav">Memory</button>
<button class="meeting-row" aria-current="page" id="meeting-nav">Meeting</button>
<ul class="chat-list"><li data-current="true" id="chat-row"><button class="chat-open" id="chat-nav">Chat</button></li></ul>
<div class="command-palette-option" aria-selected="true" id="command-row">Command</div>
<ul id="notes-menu"><li role="option" aria-selected="true" id="notes-option">Block</li></ul>
<button class="accent-swatch" aria-pressed="true" id="swatch" data-accent="purple" aria-label="Purple"></button>
<label class="memory-choice" id="memory-choice"><input type="radio" checked>Memory choice</label>
<article class="card memory-system-card" data-active-memory id="memory-card">Active memory</article>
</body></html>
"""
let checks = """
const root = document.documentElement;
const el = id => document.getElementById(id);
const style = id => getComputedStyle(el(id));
const fail = (message) => { throw new Error(message); };
const eq = (actual, expected, name) => { if (actual !== expected) fail(`${name}: ${actual} != ${expected}`); };
let passed = 0;
function visible(id, color, width, offset) {
  const s = style(id); eq(s.outlineStyle, 'solid', id+' outline'); eq(s.outlineColor,color,id+' color');
  eq(s.outlineWidth,width,id+' width'); eq(s.outlineOffset,offset,id+' offset'); passed++;
}
function hidden(id) { eq(style(id).outlineStyle,'none',id+' duplicate outline'); passed++; }
function focus(id) {
  document.querySelectorAll('[data-qa-focus]').forEach(node => { node.removeAttribute('data-qa-focus'); node.removeAttribute('data-qa-focus-visible'); });
  el(id).focus(); eq(document.activeElement.id,id,id+' active element');
  el(id).setAttribute('data-qa-focus','');el(id).setAttribute('data-qa-focus-visible','');
}
for (const theme of ['light','dark']) for(const accent of ['blue','purple','custom']) for(const contrast of ['normal','more']) {
  root.dataset.theme=theme;root.dataset.accent=accent;root.dataset.contrast=contrast;
  const strong=contrast==='more'||matchMedia('(prefers-contrast: more)').matches;
  root.style.removeProperty('--accent');root.style.removeProperty('--accent-contrast');
  if(accent==='custom') {root.style.setProperty('--accent', theme==='light'?'#8C2250':'#F6B8D0');root.style.setProperty('--accent-contrast',theme==='light'?'#FFFFFF':'#000000');}
  const color=style('button').backgroundColor;
  const width=strong?'3px':'2px';
  for (const [id,parent] of [['tags','tags-label'],['password','password-label'],['search','search-label'],['number','number-label'],['date','date-label'],['select','select-label'],['notes','textarea-label']]) {
    focus(id); visible(id,color,width,'-1px'); eq(style(id).borderTopColor,color,id+' border'); hidden(parent);
  }
  focus('settings');visible('settings',color,width,'-1px');
  focus('button');visible('button',color,width,'2px');
  const accentColor=style('button').backgroundColor;
  for(const id of ['checkbox','radio']) {focus(id);visible(id,color,width,'2px');hidden(id+'-label');eq(style(id).accentColor,accentColor,id+' checked accent');}
  focus('file');hidden('file');visible('file-label',color,width,'2px');
  focus('compose');hidden('compose');visible('composer',color,width,'-1px');
  focus('composer-button');visible('composer-button',color,width,'2px');hidden('composer');
  focus('command');visible('command',color,width,'-1px');hidden('palette');
  focus('quick');visible('quick',color,width,'-1px');
  focus('timeline');hidden('timeline');eq(style('timeline-now').backgroundColor,color,'timeline line');passed++;
  const selectedBackground=style('home-nav').backgroundColor, selectedColor=style('home-nav').color;
  for (const id of ['settings-nav','help-nav','memory-nav','meeting-nav','chat-row','command-row','notes-option']) {
    eq(style(id).backgroundColor,selectedBackground,id+' selected fill');eq(style(id).color,selectedColor,id+' selected text');passed++;
  }
  for (const id of ['home-nav','settings-nav','help-nav','memory-nav','meeting-nav','chat-nav']) {focus(id);visible(id,color,width,'-2px');}
  eq(style('memory-choice').backgroundColor,selectedBackground,'memory choice selected fill');passed++;
  eq(style('swatch').outlineColor,color,'selected swatch accent edge');passed++;
  eq(style('swatch').outlineWidth,'1px','swatch selection edge');eq(style('swatch').boxShadow,'none','swatch no stacked shadow');passed++;
  focus('swatch');visible('swatch',color,width,'2px');eq(style('swatch').boxShadow,'none','focused swatch no stacked shadow');passed++;
}
return passed;
"""
final class Runner: NSObject, WKNavigationDelegate {
    var view: WKWebView!
    func start(css: String) {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        view = WKWebView(frame: NSRect(x: 0, y: 0, width: 980, height: 640), configuration: config)
        view.navigationDelegate = self
        view.loadHTMLString(html.replacingOccurrences(of: "CSS_PLACEHOLDER", with: css), baseURL: nil)
    }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        view.callAsyncJavaScript(checks, arguments: [:], in: nil, in: .page) { result in
            switch result {
            case .success(let value): print("WKWebView focus assertions passed: \(value)"); exit(0)
            case .failure(let error): fputs("Focus assertion failed: \(error)\n", stderr); exit(1)
            }
        }
    }
}
guard CommandLine.arguments.count == 2 else { fatalError("Supply the built production CSS path") }
let css = try String(contentsOfFile: CommandLine.arguments[1], encoding: .utf8)
    .replacingOccurrences(of: ":focus-visible", with: "[data-qa-focus-visible]")
    .replacingOccurrences(of: ":focus(?![-\\w])", with: "[data-qa-focus]", options: .regularExpression)
let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
let runner = Runner()
runner.start(css: css)
DispatchQueue.main.asyncAfter(deadline: .now() + 20) { fputs("WKWebView focus test timed out\n", stderr); exit(2) }
RunLoop.main.run()
