// No fetch handler, cache or token storage. Real approvals must be online.
self.addEventListener("install",event=>event.waitUntil(self.skipWaiting()));
self.addEventListener("activate",event=>event.waitUntil(self.clients.claim()));
self.addEventListener("push",event=>{
  let message={};
  try{message=event.data?.json()||{};}catch{}
  if(!["approval","run_failed"].includes(message.type))return;
  const failed=message.type==="run_failed";
  // Generic notification protects code, paths and sensitive prompt content.
  event.waitUntil(self.registration.showNotification(failed?"O-AGENT task needs attention":"O-AGENT approval needed",{
    body:failed?"Open your command center to inspect a failed task":"Open your command center to review a real agent request",
    icon:"/icon.svg",badge:"/icon.svg",tag:failed?"oagent-run-failed":"oagent-approval",renotify:true,
    data:{view:failed?"runs":"approvals"},
  }));
});
self.addEventListener("notificationclick",event=>{
  event.notification.close();
  const failed=event.notification.data?.view==="runs";
  const page=new URL(failed?"/?view=runs":"/?view=approvals",self.location.origin).href;
  event.waitUntil((async()=>{
    const windows=await self.clients.matchAll({type:"window",includeUncontrolled:true});
    for(const client of windows){
      if(new URL(client.url).origin===self.location.origin){
        await client.focus();
        client.postMessage({type:failed?"oagent-review-runs":"oagent-review-approvals"});
        return;
      }
    }
    await self.clients.openWindow(page);
  })());
});
