function openFileViewer(url, isPdf, title) {
  const overlay = document.createElement("div");
  overlay.style.cssText = "position:fixed;inset:0;z-index:10000;background:rgba(0,0,0,.9);display:flex;flex-direction:column;padding:16px;";

  const close = document.createElement("button");
  close.type = "button";
  close.textContent = "✕ Close";
  close.style.cssText = "align-self:flex-end;margin-bottom:12px;padding:8px 16px;cursor:pointer;background:#fff;color:#111;border-radius:999px;font-weight:600;";
  const view = document.createElement(isPdf ? "iframe" : "img");
  view.src = url;
  if (isPdf) view.title = title; else view.alt = title;
  view.style.cssText = "flex:1;min-height:0;width:100%;border:0;object-fit:contain;";

  const onKey = e => { if (e.key === "Escape") shut(); };
  function shut() {
    overlay.remove();
    document.removeEventListener("keydown", onKey);
  }

  close.addEventListener("click", shut);
  document.addEventListener("keydown", onKey);
  overlay.append(close, view);
  document.body.appendChild(overlay);
  close.focus();
}