const checklist = '<path d="m3 6 1.5 1.5L7 4m-4 9 1.5 1.5L7 11m-4 9 1.5 1.5L7 18M11 6h10m-10 7h10m-10 7h10"/>';
const paths = {
  code:'<path d="m8 7-5 5 5 5m8-10 5 5-5 5m-3-14-2 18"/>',
  more:'<circle cx="4" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="20" cy="12" r="1"/>',
  checklist,
  compare:'<rect x="3" y="5" width="7" height="14" rx="1.5"/><rect x="14" y="5" width="7" height="14" rx="1.5"/>',
  estimate:'<rect x="4" y="2.5" width="16" height="19" rx="2"/><path d="M7 8h10m-10 5h3m3 0h4m-10 4h3m3 0h4"/>',
  arrow:'<path d="M5 12h14m-5-5 5 5-5 5"/>',
  chat:'<path d="M20 14a3 3 0 0 1-3 3H9l-5 4v-4.6A3 3 0 0 1 3 14V7a3 3 0 0 1 3-3h11a3 3 0 0 1 3 3Z"/><path d="M7.5 9h8m-8 3.5h5"/>',
  work: checklist,
  profile:'<rect x="4" y="3" width="16" height="18" rx="2"/><circle cx="12" cy="10" r="3"/><path d="M8 17c.6-2 2-3 4-3s3.4 1 4 3"/>',
  knowledge:'<path d="M4 4.5c3.5-.8 5.5-.3 8 1.3 2.5-1.6 4.5-2.1 8-1.3v14c-3.5-.8-5.5-.3-8 1.3-2.5-1.6-4.5-2.1-8-1.3ZM12 6v13"/>',
  connections:'<path d="m9 15 6-6m-5-2 2-2a4.2 4.2 0 0 1 6 6l-2 2m-2 4-2 2a4.2 4.2 0 0 1-6-6l2-2"/>',
  mic:'<path d="M4 10v2a8 8 0 0 0 16 0v-2"/><path d="M12 20v2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/><path d="M8.5 14.5c1 .9 2.2 1.3 3.5 1.3s2.5-.4 3.5-1.3"/>',
  agents:'<circle cx="9" cy="8.5" r="3.2"/><path d="M3 19.5c.7-3.4 3-5.2 6-5.2s5.3 1.8 6 5.2"/><path d="M16 5.6a3 3 0 0 1 0 5.8M17.6 14.6c1.8.6 3 2.3 3.4 4.9"/>',
  autopilot:'<path d="M2 12h5l3-7 4 14 3-7h5"/>',
  settings:'<path d="M4 7h6m4 0h6M4 17h10m4 0h2"/><circle cx="12" cy="7" r="2"/><circle cx="16" cy="17" r="2"/>',
  note:'<path d="M13 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7M10 14l1-4 7-7 3 3-7 7Z"/>',
  source:'<path d="m8 13 6-6a2.2 2.2 0 0 1 3 3l-7 7a4 4 0 0 1-5.6-5.6l8-8"/>',
  goal:'<path d="M5 21V4m0 1c5-4 9 4 15 0l-2 4 2 3c-6 4-10-4-15 0"/>',
  search:'<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
  refresh:'<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/>',
  documents:'<path d="M6 3h9l4 4v14H6ZM14 3v5h5M9 12h7m-7 4h5"/>',
};
export function controlIcon(name) {
  const icon = document.createElementNS("http://www.w3.org/2000/svg","svg");
  for (const [key,value] of Object.entries({viewBox:"0 0 24 24",width:"18",height:"18",fill:"none",stroke:"currentColor","stroke-width":"1.65","stroke-linecap":"round","stroke-linejoin":"round","aria-hidden":"true",focusable:"false"}))
    icon.setAttribute(key,value);
  icon.innerHTML=paths[name];
  return icon;
}
