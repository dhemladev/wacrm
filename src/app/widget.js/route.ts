/**
 * Telesure R7: the website chat widget. One tag on the client's site:
 *   <script src="https://wacrm.telesure.in/widget.js" data-id="abc123" async></script>
 * Standalone (no framework), reads its settings from /api/public/widget/<id>
 * and opens WhatsApp through the tracked /w/<id> link.
 */
export const dynamic = 'force-static'

const SCRIPT = String.raw`(function () {
  var s = document.currentScript || document.querySelector('script[data-id][src*="widget.js"]');
  if (!s || window.__wacrmWidget) return;
  window.__wacrmWidget = true;
  var id = s.getAttribute('data-id');
  if (!/^[a-z0-9]{6}$/.test(id || '')) return;
  var base = new URL(s.src).origin;
  fetch(base + '/api/public/widget/' + id).then(function (r) { return r.ok ? r.json() : null; }).then(function (c) {
    if (!c || !c.enabled) return;
    var path = location.href;
    function has(list) { for (var i = 0; i < list.length; i++) { if (path.indexOf(list[i]) !== -1) return true; } return false; }
    if (c.showOn && c.showOn.length && !has(c.showOn)) return;
    if (c.hideOn && c.hideOn.length && has(c.hideOn)) return;
    var mobile = window.matchMedia('(max-width: 768px)').matches;
    if ((mobile && !c.mobile) || (!mobile && !c.desktop)) return;
    setTimeout(function () { draw(c); }, Math.max(0, Number(c.delaySeconds) || 0) * 1000);
  }).catch(function () {});

  function el(tag, css, text) { var e = document.createElement(tag); if (css) e.style.cssText = css; if (text) e.textContent = text; return e; }

  function draw(c) {
    var side = c.position === 'left' ? 'left:20px;' : 'right:20px;';
    var root = el('div', 'position:fixed;bottom:20px;' + side + 'z-index:2147483000;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;display:flex;flex-direction:column;align-items:' + (c.position === 'left' ? 'flex-start' : 'flex-end') + ';gap:10px;');
    root.setAttribute('data-wacrm-widget', '');
    var open = function () {
      var href = c.href + (c.href.indexOf('?') === -1 ? '?' : '&') + 'p=' + encodeURIComponent(location.href.slice(0, 400));
      window.open(href, '_blank', 'noopener');
    };
    if (c.greeting) {
      var card = el('div', 'max-width:260px;background:#fff;color:#111;border-radius:14px;box-shadow:0 8px 24px rgba(0,0,0,.18);padding:12px 14px;font-size:14px;line-height:1.4;position:relative;cursor:pointer;');
      var close = el('button', 'position:absolute;top:4px;' + (c.position === 'left' ? 'right' : 'right') + ':8px;border:0;background:none;color:#888;font-size:16px;cursor:pointer;', '\u00d7');
      close.setAttribute('aria-label', 'Close');
      close.onclick = function (e) { e.stopPropagation(); card.remove(); };
      card.appendChild(close);
      if (c.agentName || c.avatarUrl) {
        var head = el('div', 'display:flex;align-items:center;gap:8px;margin-bottom:6px;font-weight:600;');
        if (c.avatarUrl) { var img = el('img', 'width:28px;height:28px;border-radius:50%;object-fit:cover;'); img.src = c.avatarUrl; img.alt = ''; head.appendChild(img); }
        if (c.agentName) head.appendChild(el('span', '', c.agentName));
        card.appendChild(head);
      }
      card.appendChild(el('div', 'padding-right:12px;', c.greeting));
      card.onclick = open;
      root.appendChild(card);
    }
    var btn = el('button', 'display:flex;align-items:center;gap:8px;border:0;border-radius:999px;padding:12px 18px;background:' + c.color + ';color:#fff;font-size:15px;font-weight:600;cursor:pointer;box-shadow:0 6px 18px rgba(0,0,0,.2);');
    btn.innerHTML = '<svg width="22" height="22" viewBox="0 0 24 24" fill="#fff" aria-hidden="true"><path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2zm0 18.2c-1.5 0-3-.4-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.3-.4.2-.4.7-1.3.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5c-.2 0-.4.1-.6.3-.2.2-.8.8-.8 2s.8 2.3.9 2.5c.1.2 1.6 2.5 4 3.5 1.5.6 2.1.7 2.8.6.5-.1 1.5-.6 1.7-1.2.2-.6.2-1.1.1-1.2l-.5-.3z"/></svg>';
    btn.appendChild(el('span', '', c.buttonText || 'Chat with us'));
    btn.setAttribute('aria-label', c.buttonText || 'Chat on WhatsApp');
    btn.onclick = open;
    root.appendChild(btn);
    document.body.appendChild(root);
  }
})();`

export function GET() {
  return new Response(SCRIPT, {
    headers: {
      'Content-Type': 'application/javascript; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
      'Access-Control-Allow-Origin': '*',
    },
  })
}
