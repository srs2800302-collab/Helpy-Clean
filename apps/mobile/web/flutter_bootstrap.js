{{flutter_js}}
{{flutter_build_config}}

(() => {
  let receive, channel;
  window.helpyPreview = Object.freeze({
    listen(callback) {
      receive = callback;
      parent.postMessage({ type: 'helpy.preview.ready' }, location.origin);
    },
    applied(serial) { channel?.postMessage({ type: 'helpy.preview.applied', serial }); },
    rejected(serial) { channel?.postMessage({ type: 'helpy.preview.rejected', serial }); },
    cleared(serial) { channel?.postMessage({ type: 'helpy.preview.cleared', serial }); },
  });
  addEventListener('message', event => {
    if (event.source !== parent || event.origin !== location.origin || !receive) return;
    if (channel || !event.data || Object.keys(event.data).join(',') !== 'type' || event.data.type !== 'helpy.preview.channel' || event.ports.length !== 1) return;
    channel = event.ports[0];
    channel.onmessage = message => {
      const value = message.data;
      if (value && Object.keys(value).sort().join(',') === 'serial,type' && value.type === 'helpy.preview.clear' && Number.isSafeInteger(value.serial)) { receive(JSON.stringify(value)); return; }
      if (!value || Object.keys(value).sort().join(',') !== 'catalog,serial,type' || value.type !== 'helpy.preview.snapshot' || !Number.isSafeInteger(value.serial)) return;
      receive(JSON.stringify(value));
    };
    channel.start();
  });
  _flutter.loader.load({ config: { canvasKitBaseUrl: new URL('canvaskit/', document.baseURI).href } });
})();
