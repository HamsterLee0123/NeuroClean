import english from "./english.js";

const key = "neuroclean.language";
const attributes = ["aria-label", "title", "placeholder", "alt", "label"];
const original = new WeakMap();
const chinese = /[\u3400-\u9fff]/;
const phrases = Object.keys(english).filter(s => !/^\d/.test(s)).sort((a,b) => b.length-a.length)
  .map(s => s.replace(/[.*+?^${}()|[\]\\]/g,"\\$&"));
const fragments = new RegExp(phrases.join("|"),"gu");

// Match a complete message first. Dynamic readouts concatenate fixed labels
// with quantities, units and channel identifiers that must stay unchanged.
export function translate(text) {
  if (!chinese.test(text)) return text;
  const source = text.trim().replace(/\s+/g," ");
  const result = english[source] ?? source.replace(fragments, s => " "+english[s]+" ")
    .replace(/。/g,". ").replace(/，/g,", ").replace(/（/g," (").replace(/）/g,") ")
    .replace(/(\d)\/ (\d)/g,"$1/$2")
    .replace(/ +/g," ").replace(/ ([,.;%)])/g,"$1").replace(/\.\.(?!\.)/g,".")
    .replace(/\b1 ((?:QC )?interval|segment|channel|event|epoch)s\b/g,"1 $1").trim();
  return text.replace(text.trim(), () => result);
}

export function localized(text) {
  return document.documentElement.lang === "en" ? translate(text) : text;
}

function update(node, attr) {
  const value = attr ? node.getAttribute(attr) : node.data;
  const saved = original.get(node);
  if (!value || (!saved && !chinese.test(value))) return;
  const last = saved?.[attr];
  const source = last?.shown === value ? last.source : value;
  const shown = localized(source);
  if (shown === value) return;
  const values = saved ?? {};
  values[attr] = { source, shown };
  original.set(node,values);
  if (attr) node.setAttribute(attr,shown);
  else {
    const parent = node.parentElement;
    // Options without explicit values otherwise change form data on translation.
    if (parent.matches("option:not([value])")) parent.setAttribute("value",parent.value);
    node.data = shown;
  }
}

const skip = 'script,style,pre,code,textarea,[translate="no"],[data-trace],#file-name,#lab-name,#channel option,#lab-channel option,#py-lead option,#audit-lead option,#ic-lead option';

function render(node) {
  if (node.nodeType === Node.TEXT_NODE) {
    if (node.parentElement && !node.parentElement.closest(skip)) update(node,"");
    return;
  }
  if (node.nodeType !== Node.ELEMENT_NODE || node.matches(skip)) return;
  for (const name of attributes) if (node.hasAttribute(name)) update(node,name);
  for (const child of node.childNodes) render(child);
}

export function setupLanguage(redraw) {
  const button = document.getElementById("language");
  const observer = new MutationObserver(records => {
    for (const r of records) {
      if (!r.target.isConnected || r.target.closest?.(skip)) continue;
      if (r.type === "attributes") update(r.target,r.attributeName);
      else if (r.type === "characterData") render(r.target);
      else for (const node of r.addedNodes) if (node.isConnected) render(node);
    }
  });
  function select(lang) {
    observer.disconnect();
    document.documentElement.lang = lang;
    button.textContent = lang === "en" ? "中文" : "EN";
    button.setAttribute("aria-label",lang === "en" ? "切换到中文" : "Switch to English");
    render(document.documentElement);
    if (lang === "en") observer.observe(document.documentElement, {
      subtree:true,childList:true,characterData:true,attributeFilter:attributes,
    });
    redraw();
  }
  button.onclick = () => {
    const next = document.documentElement.lang === "en" ? "zh-CN" : "en";
    select(next);
    try { localStorage.setItem(key,next); } catch { /* Session-only preference. */ }
  };
  let saved;
  try { saved = localStorage.getItem(key); } catch { /* Storage may be disabled. */ }
  if (saved === "en") select(saved);
}
