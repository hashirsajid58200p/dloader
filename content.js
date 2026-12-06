(()=>{var O={themeMode:"dark",inlineButton:!0,skipAdVideos:!0,proxyUrl:"",threads:8,minSizeBytes:524288};function Q(u="dl"){return`${u}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2,8)}`}function q(u){if(!u||!Number.isFinite(u)||u<=0)return"";let p=["B","KB","MB","GB"],d=u,f=0;for(;d>=1024&&f<p.length-1;)d/=1024,f++;let m=f>=2?1:0;return`${d.toFixed(m)} ${p[f]}`}function Z(u){return!u||!Number.isFinite(u)||u<=0?"":`${q(u)}/s`}function X(u,p){let d=Number(u)||0;return d>=2160?"2160p 4K":d>=1440?"1440p":d>=1080?"1080p":d>=720?"720p":d>=540?"540p":d>=480?"480p":d>=360?"360p":d>=240?"240p":d>0?`${d}p`:p>=1920?"1080p":p>=1280?"720p":"Auto"}function tt(u,p=!0){let d=(u||"").toLowerCase();return!d.startsWith("http://")&&!d.startsWith("https://")||["google-analytics.com","facebook.com/tr","analytics.","pixel.","telemetry."].some(w=>d.includes(w))?!0:p?["doubleclick.net","googlesyndication.com","googleadservices.com","imasdk.googleapis.com","exoclick.com","exosrv.com","trafficjunky.","trafficstars.","tsyndicate.com","juicyads.com","adserver.","adservice.","adnxs.com","spotxchange.com","springserve.com","innovid.com","teads.tv","taboola.com","outbrain.com","mgid.com","vpaid","preroll","pre-roll","midroll","outstream","/vast","/ad/","/ads/","ad_break","adunit"].some(w=>d.includes(w)):!1}function et(u){if(!u)return[];let p=u.thumbnail||"",d=u.sourceUrl||"",f=/(?:youtube\.com\/(?:watch\?.*v=|shorts\/|embed\/)|youtu\.be\/|i\.ytimg\.com\/vi\/)([a-zA-Z0-9_-]{11})/.exec(`${d} ${p}`);if(f){let x=f[1];return[{label:"Max Res",meta:"JPG \xB7 1280\xD7720",ext:"jpg",url:`https://i.ytimg.com/vi/${x}/maxresdefault.jpg`,fallbackUrl:`https://i.ytimg.com/vi/${x}/hqdefault.jpg`},{label:"Standard HD",meta:"JPG \xB7 480\xD7360",ext:"jpg",url:`https://i.ytimg.com/vi/${x}/hqdefault.jpg`}]}if(!p)return[];if(p.startsWith("data:image/"))return[{label:"Video Frame",meta:"JPG \xB7 Frame capture",ext:"jpg",url:p}];let m=p.startsWith("//")?`https:${p}`:p;if(!m.startsWith("http://")&&!m.startsWith("https://"))return[];let w=/\.(jpe?g|png|webp)(?:[?#]|$)/i.exec(m),B=w?w[1].toLowerCase().replace("jpeg","jpg"):"jpg";return[{label:"Cover Image",meta:`${B.toUpperCase()} \xB7 Original`,ext:B,url:m}]}(function(){if(window.__dloaderContentLoaded)return;window.__dloaderContentLoaded=!0;let u=O.inlineButton,p=O.skipAdVideos,d="",f=null,m=null,w=null,B=null,x=!1,E="video",y=null,N=null;function F(){return typeof chrome<"u"&&!!chrome.runtime?.id}function A(t){return F()?new Promise(n=>{try{chrome.runtime.sendMessage(t,e=>{chrome.runtime.lastError?n(null):n(e||null)})}catch{n(null)}}):Promise.resolve(null)}function T(){return window.location.hostname.includes("youtube.com")}function I(){if(!T())return!0;let t=window.location.pathname;return t.startsWith("/watch")||t.startsWith("/shorts/")}function V(){if(!T())return!1;let t=document.querySelector(".html5-video-player");return t?t.classList.contains("ad-showing")||t.classList.contains("ad-interrupting"):!1}function H(){let t=Array.from(document.querySelectorAll("video"));try{let n=document.querySelectorAll('[class*="player"], [id*="player"], media-controller, media-theme, media-player, video-js');for(let e of n)e.shadowRoot&&t.push(...e.shadowRoot.querySelectorAll("video"))}catch{}return Array.from(new Set(t))}let nt=/(?:^|[^a-z])(ad|ads|advert|advertisement|sponsor|sponsored|promo|preroll|pre-roll|midroll|outstream|vast|vpaid|ima|exoclick|trafficjunky|trafficstars|tsyndicate|juicyads|doubleclick|googlesyndication|adserver|adunit|banner)(?:$|[^a-z])/i;function P(t){if(!p)return!1;let n=t.currentSrc||t.src||"";if(n&&tt(n,!0))return!0;let e=t.duration;if(Number.isFinite(e)&&e>0&&e<=35&&(t.muted||t.loop||t.autoplay))return!0;let o=t;for(let i=0;i<6&&o&&o!==document.body;i++){let r=`${o.id||""} ${typeof o.className=="string"?o.className:""} ${o.getAttribute?.("aria-label")||""} ${o.getAttribute?.("data-ad")||""}`;if(r.trim()&&nt.test(r))return!0;o=o.parentElement}return!1}function W(t){if(!t||!document.contains(t))return!1;let n=t.getBoundingClientRect();if(n.width<280||n.height<160||n.bottom<=20||n.top>=window.innerHeight-20)return!1;if(T())return!I()||p&&V()?!1:t.classList.contains("html5-main-video")||n.width>=320;if(P(t)||!!!(t.currentSrc||t.src||t.poster||t.querySelector("source[src]"))&&t.readyState<1)return!1;let o=t.duration;return!(p&&Number.isFinite(o)&&o>0&&o<5)}function z(t){let n=t.getBoundingClientRect(),e=Number.isFinite(t.duration)?t.duration:0,o=n.width*n.height;return!t.paused&&!t.ended&&(o+=8e5),e>35&&(o+=1e6+e*100),t.currentTime>0&&(o+=1e5),t.classList.contains("html5-main-video")&&(o+=1e7),o}function ot(){if(!I()||p&&V())return null;let t=H().filter(W);return t.length===0?null:(t.sort((n,e)=>z(e)-z(n)),t[0])}function R(t){if(!t||typeof t!="string")return"";let n=t.trim();if(!n||n.startsWith("data:image/gif"))return"";if(n.startsWith("data:image/"))return n;try{let e=new URL(n,window.location.href).href;return e.startsWith("http://")||e.startsWith("https://")?e:""}catch{return""}}function j(){if(T()){let o=document.querySelector("ytd-watch-metadata h1, h1.ytd-video-primary-info-renderer");if(o?.textContent?.trim())return o.textContent.trim()}let t=document.querySelector('meta[property="og:title"]')?.getAttribute("content"),n=document.querySelector("main h1, article h1, h1.title, h1")?.textContent?.trim();return(t||n||document.title||"Video").trim().replace(/^\(\d+\)\s*/,"").replace(/\s*[-|•]\s*YouTube$/i,"").trim()||"Video"}function rt(){let t=document.querySelectorAll('script[type="application/ld+json"]');for(let n of t)try{let e=JSON.parse(n.textContent||""),o=Array.isArray(e)?e:[e];for(let i of o){let r=i?.thumbnailUrl||i?.thumbnail?.contentUrl||i?.image,a=Array.isArray(r)?r[0]:typeof r=="object"?r?.url:r,s=R(a);if(s)return s}}catch{}return""}function it(t){if(T()){let r=new URL(window.location.href),a=r.pathname.startsWith("/shorts/")?r.pathname.split("/")[2]:r.searchParams.get("v");if(a)return`https://i.ytimg.com/vi/${a}/hqdefault.jpg`}let n=['meta[property="og:image"]','meta[property="og:image:secure_url"]','meta[name="twitter:image"]','meta[property="twitter:image"]','meta[itemprop="thumbnailUrl"]','link[rel="image_src"]'];for(let r of n){let a=document.querySelector(r),s=a?.getAttribute("content")||a?.getAttribute("href"),l=R(s);if(l)return l}let e=rt();if(e)return e;let o=t?.poster||t?.getAttribute?.("poster")||t?.getAttribute?.("data-poster"),i=R(o);if(i)return i;if(t?.parentElement){let r=t.closest('[class*="player"], [id*="player"], [class*="video"]')||t.parentElement,a=r?.querySelector('img[class*="poster"], img[class*="thumb"], .vjs-poster img'),s=R(a?.currentSrc||a?.src||a?.getAttribute?.("data-src"));if(s)return s;let l=r?.querySelector('[class*="poster"]');if(l){let g=getComputedStyle(l).backgroundImage||"",h=/url\(["']?([^"')]+)["']?\)/.exec(g),c=R(h?.[1]);if(c)return c}}if(t&&t.readyState>=2&&t.videoWidth>0&&t.videoHeight>0)try{let r=document.createElement("canvas");r.width=320,r.height=Math.round(t.videoHeight/t.videoWidth*320)||180,r.getContext("2d").drawImage(t,0,0,r.width,r.height);let s=r.toDataURL("image/jpeg",.78);if(s&&s.length>1e3)return s}catch{}return""}function at(t){let n=[],e=new Set;for(let o of t)for(let i of o.querySelectorAll("track[src]")){let r=(i.kind||"subtitles").toLowerCase();r!=="subtitles"&&r!=="captions"||!i.src||!i.src.startsWith("http")||e.has(i.src)||(e.add(i.src),n.push({url:i.src,label:i.label||i.srclang||"Subtitles",lang:i.srclang||""}))}return n}function st(t,n){if(!T())for(let e of t){let o=!!e.mediaKeys,i=[];e.currentSrc&&e.currentSrc.startsWith("http")&&i.push(e.currentSrc),e.src&&e.src.startsWith("http")&&i.push(e.src),e.querySelectorAll("source[src]").forEach(g=>{g.src&&g.src.startsWith("http")&&i.push(g.src)});let r=Array.from(new Set(i));if(r.length===0&&!o)continue;let a=e.videoHeight||0,s=e.videoWidth||0,l=r.map(g=>{let h=g.toLowerCase(),c=h.includes(".m3u8"),L=h.includes(".webm")?"webm":"mp4";return{id:Q("fmt"),url:g,height:a,width:s,tier:a>=2160?"4K UHD":a>=1440?"2K QHD":a>=1080?"FHD":a>=720?"HD":a>0?"SD":"",label:a?X(a,s):c?"HLS":L.toUpperCase(),ext:L,protocol:c?"hls":"direct",hasVideo:!0,hasAudio:!0}});A({action:"REPORT_PLATFORM_MEDIA",media:{dedupKey:r[0]?`dom_${r[0].split("?")[0]}`:`dom_drm_${window.location.href}`,sourceUrl:r[0]||window.location.href,host:window.location.hostname.replace(/^www\./,""),title:n.title,thumbnail:n.thumbnail,duration:Number.isFinite(e.duration)?e.duration:0,protocol:l[0]?.protocol||"direct",isDrm:o,headers:{referer:window.location.href,origin:window.location.origin},formats:l,subtitles:n.subtitles}})}}function S(){x=!1,f&&(f.remove(),f=null,m=null,w=null)}function U(){if(!f||!w)return;if(!document.contains(w)||!W(w)){f.style.display="none";return}let t=w.getBoundingClientRect();f.style.display="block";let n=T()?68:12,e=Math.max(n,t.top+12),o=Math.max(12,window.innerWidth-t.right+12);f.style.top=`${e}px`,f.style.right=`${o}px`;let i=m?.getElementById("dl-popover");if(i){i.style.width=`${Math.max(260,Math.min(356,window.innerWidth-o-12))}px`;let r=m.getElementById("dl-pop-body");r&&(r.style.maxHeight=`${Math.max(140,Math.min(260,window.innerHeight-e-165))}px`)}}function k(t,n=!1){if(!m)return;let e=m.getElementById("dl-caption");e&&(e.textContent=t,e.classList.toggle("active",n))}let M='<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>',G='<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>',lt='<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';function D(){if(!m)return;let t=m.getElementById("dl-popover");if(!t||(t.classList.toggle("open",x),!x))return;let n=m.getElementById("dl-pop-title"),e=m.getElementById("dl-best-btn"),o=m.getElementById("dl-tab-subs"),i=m.getElementById("dl-tab-thumb"),r=m.getElementById("dl-pop-body");if(m.querySelectorAll(".tab-btn").forEach(c=>{c.classList.toggle("active",c.dataset.tab===E)}),!y){n.textContent=j(),e.style.display="none",o.style.display="none",i&&(i.style.display="none"),r.innerHTML='<div class="empty-msg">Scanning video qualities\u2026</div>';return}if(n.textContent=y.title||j(),y.isDrm&&(!y.formats||y.formats.length===0)){e.style.display="none",o.style.display="none",i&&(i.style.display="none"),r.innerHTML=`
        <div class="drm-box">
          <img src="${chrome.runtime.getURL("images/mascot-error.png")}" alt="" />
          <div>
            <div class="drm-title">DRM protected</div>
            <div class="drm-sub">Encrypted stream cannot be downloaded</div>
          </div>
        </div>
      `;return}let a=y.formats||[],s=a.filter(c=>c.hasVideo!==!1),l=a.filter(c=>c.hasVideo===!1),g=y.subtitles||[],h=et(y);if(o.style.display=g.length>0?"inline-flex":"none",i&&(i.style.display=h.length>0?"inline-flex":"none"),E==="subs"&&g.length===0&&(E="video"),E==="thumb"&&h.length===0&&(E="video"),e.style.display=s.length>0?"inline-flex":"none",s.length>0&&(e.innerHTML=`${M}<span class="btn-lbl">Best ${s[0].label||"MP4"}</span>`,e.onclick=()=>K(y,s[0])),r.replaceChildren(),E==="video"){if(s.length===0){r.innerHTML='<div class="empty-msg">No video qualities found</div>';return}for(let c of s)r.appendChild(Y(y,c))}else if(E==="audio"){if(l.length===0){r.innerHTML='<div class="empty-msg">No audio tracks found</div>';return}for(let c of l)r.appendChild(Y(y,c))}else if(E==="subs")for(let c of g){let L=document.createElement("div");L.className="fmt-row";let $=document.createElement("div");$.className="fmt-left";let C=document.createElement("span");C.className="fmt-label",C.textContent=c.label||c.lang||"Subtitles";let _=document.createElement("span");_.className="fmt-meta",_.textContent=c.url.toLowerCase().includes(".srt")?"SRT":"VTT",$.append(C,_);let b=document.createElement("button");b.type="button",b.className="fmt-btn",b.title=`Download ${c.label||"subtitles"}`,b.setAttribute("aria-label",b.title),b.innerHTML=M,b.addEventListener("click",async()=>{await A({action:"DOWNLOAD_SUBTITLE",title:y.title,subtitle:c}),b.innerHTML=G,setTimeout(()=>{b.innerHTML=M},1500)}),L.append($,b),r.appendChild(L)}else if(E==="thumb")for(let c of h){let L=document.createElement("div");L.className="fmt-row";let $=document.createElement("div");$.className="fmt-left";let C=document.createElement("span");C.className="fmt-label",C.style.width="auto",C.textContent=c.label;let _=document.createElement("span");_.className="fmt-meta",_.textContent=c.meta,$.append(C,_);let b=document.createElement("button");b.type="button",b.className="fmt-btn",b.title=`Download ${c.label} thumbnail`,b.setAttribute("aria-label",b.title),b.innerHTML=M,b.addEventListener("click",async()=>{await A({action:"DOWNLOAD_THUMBNAIL",title:y.title,thumbnail:c,headers:{referer:window.location.href,origin:window.location.origin}}),b.innerHTML=G,setTimeout(()=>{b.innerHTML=M},1500)}),L.append($,b),r.appendChild(L)}}function Y(t,n){let e=document.createElement("div");e.className="fmt-row";let o=document.createElement("div");o.className="fmt-left";let i=document.createElement("span");i.className="fmt-label",i.textContent=n.label||"Auto",o.appendChild(i);let r=[(n.ext||"mp4").toUpperCase()];n.fps>=50&&r.push(`${Math.round(n.fps)}fps`);let a=q(n.sizeBytes||n.estimatedBytes);a&&r.push(a);let s=document.createElement("span");s.className="fmt-meta",s.textContent=r.join(" \xB7 "),o.appendChild(s);let l=document.createElement("button");return l.type="button",l.className="fmt-btn",l.title=`Download ${n.label||"video"}`,l.setAttribute("aria-label",l.title),l.innerHTML=M,l.addEventListener("click",()=>K(t,n)),e.append(o,l),e}async function K(t,n){x=!1,D(),k("Starting\u2026",!0);let e=await A({action:"START_DOWNLOAD",media:t,format:n});e?.success?(N=e.jobId,k("0%",!0)):(k("Failed",!1),setTimeout(()=>k("Download",!1),2200))}async function ct(){if(x=!x,x){D();let t=await A({action:"GET_MY_TAB_MEDIA"});t?.media&&t.media.length>0&&(y=t.media[0]),D()}else D()}function dt(t){if(d===window.location.href)return;if(w===t&&f){U();return}S(),w=t;let n=document.createElement("div");n.id="dloader-mascot-host",n.style.cssText="position:fixed;z-index:2147483644;pointer-events:auto;";let e=n.attachShadow({mode:"open"}),o=document.createElement("style");o.textContent=`
      * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
      .wrap { position: relative; display: flex; flex-direction: column; align-items: flex-end; }
      .trigger {
        position: relative;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 3px;
        background: transparent;
        border: none;
        padding: 2px;
        cursor: pointer;
        opacity: 0.9;
        transition: transform 140ms cubic-bezier(0.22, 1, 0.36, 1), opacity 140ms ease;
      }
      .trigger:hover { opacity: 1; transform: translateY(-1px); }
      .trigger:active { transform: scale(0.96); }
      .mascot {
        width: 44px;
        height: 44px;
        object-fit: contain;
        display: block;
        filter: drop-shadow(0 2px 6px rgba(0, 0, 0, 0.45));
      }
      .caption {
        padding: 2px 7px;
        border-radius: 6px;
        background: #19191b;
        color: #ededed;
        border: 1px solid rgba(255, 255, 255, 0.14);
        font-size: 11px;
        font-weight: 600;
        line-height: 14px;
        letter-spacing: 0.01em;
        white-space: nowrap;
        font-variant-numeric: tabular-nums;
      }
      .caption.active {
        background: #f05818;
        border-color: #f05818;
        color: #ffffff;
      }
      .dismiss {
        position: absolute;
        top: -2px;
        right: -4px;
        width: 18px;
        height: 18px;
        border-radius: 999px;
        background: #19191b;
        color: #a1a1a6;
        border: 1px solid rgba(255, 255, 255, 0.16);
        font-size: 11px;
        line-height: 1;
        display: flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        opacity: 0;
        transition: opacity 140ms ease, color 140ms ease;
      }
      .wrap:hover .dismiss { opacity: 1; }
      .dismiss:hover { color: #ffffff; background: #2b2b2e; }

      .popover {
        display: none;
        margin-top: 8px;
        width: 356px;
        background: #1a1a1d;
        color: #f2f1ef;
        border: 1px solid rgba(255, 255, 255, 0.12);
        border-radius: 12px;
        box-shadow: 0 12px 32px rgba(0, 0, 0, 0.5);
        overflow: hidden;
      }
      .popover.open { display: flex; flex-direction: column; }
      .pop-head {
        height: 44px;
        padding: 0 12px;
        border-bottom: 1px solid rgba(255, 255, 255, 0.08);
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      .pop-title {
        flex: 1;
        min-width: 0;
        font-size: 13px;
        font-weight: 500;
        line-height: 1;
        color: #f2f1ef;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .close-btn {
        width: 28px;
        height: 28px;
        border-radius: 6px;
        background: #232327;
        border: 1px solid rgba(255, 255, 255, 0.08);
        color: #a5a5ac;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
        transition: background-color 140ms ease, color 140ms ease;
      }
      .close-btn:hover { background: #2c2c31; color: #f2f1ef; }

      .tabs-bar {
        height: 44px;
        padding: 0 12px;
        border-bottom: 1px solid rgba(255, 255, 255, 0.08);
        background: rgba(20, 20, 22, 0.65);
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      .tab-group {
        height: 28px;
        padding: 2px;
        border-radius: 6px;
        background: #232327;
        border: 1px solid rgba(255, 255, 255, 0.08);
        display: inline-flex;
        align-items: center;
        gap: 2px;
      }
      .tab-btn {
        height: 100%;
        padding: 0 8px;
        border-radius: 4px;
        border: 1px solid transparent;
        background: transparent;
        color: #7c7c84;
        font-size: 11px;
        font-weight: 500;
        line-height: 1;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        transition: color 140ms ease, background-color 140ms ease;
      }
      .tab-btn:hover { color: #f2f1ef; }
      .tab-btn.active {
        background: #1a1a1d;
        border-color: rgba(255, 255, 255, 0.14);
        color: #f2f1ef;
      }
      .best-btn {
        height: 28px;
        padding: 0 10px;
        border-radius: 6px;
        background: #f05818;
        color: #ffffff;
        border: 1px solid transparent;
        font-size: 11px;
        font-weight: 500;
        line-height: 1;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        white-space: nowrap;
        flex-shrink: 0;
        transition: background-color 140ms ease, transform 100ms ease;
      }
      .best-btn:hover { background: #dc4c10; }
      .best-btn:active { transform: scale(0.97); }
      .best-btn svg { display: block; flex-shrink: 0; }
      .best-btn .btn-lbl { display: inline-flex; align-items: center; line-height: 1; transform: translateY(-0.5px); }

      .pop-body {
        max-height: 264px;
        overflow-y: auto;
      }
      .pop-body::-webkit-scrollbar { width: 6px; }
      .pop-body::-webkit-scrollbar-thumb { background: rgba(255, 255, 255, 0.16); border-radius: 99px; }

      .fmt-row {
        height: 44px;
        padding: 0 12px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        border-bottom: 1px solid rgba(255, 255, 255, 0.08);
        transition: background-color 140ms ease;
      }
      .fmt-row:last-child { border-bottom: none; }
      .fmt-row:hover { background: #232327; }
      .fmt-left {
        display: flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
        flex: 1;
        font-variant-numeric: tabular-nums;
      }
      .fmt-label {
        font-size: 12px;
        font-weight: 500;
        line-height: 1;
        color: #f2f1ef;
        white-space: nowrap;
        width: 62px;
        flex-shrink: 0;
      }
      .fmt-meta {
        font-size: 11px;
        line-height: 1;
        color: #7c7c84;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .fmt-btn {
        width: 28px;
        height: 28px;
        padding: 0;
        border-radius: 6px;
        background: #f05818;
        color: #ffffff;
        border: 1px solid transparent;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
        transition: background-color 140ms ease, transform 100ms ease;
      }
      .fmt-btn:hover { background: #dc4c10; }
      .fmt-btn:active { transform: scale(0.95); }
      .fmt-btn svg { display: block; flex-shrink: 0; }
      .empty-msg {
        padding: 22px 14px;
        text-align: center;
        font-size: 12px;
        color: #85858b;
      }
      .drm-box {
        padding: 14px;
        display: flex;
        align-items: center;
        gap: 10px;
      }
      .drm-box img { width: 42px; height: 42px; object-fit: contain; }
      .drm-title { font-size: 12px; font-weight: 600; color: #ededed; }
      .drm-sub { font-size: 11px; color: #85858b; margin-top: 2px; }
    `;let i=document.createElement("div");i.className="wrap";let r=document.createElement("button");r.type="button",r.className="trigger",r.title="Download with Dloader";let a=document.createElement("img");a.className="mascot",a.src=chrome.runtime.getURL("images/mascot-ready.png"),a.alt="Dloader";let s=document.createElement("span");s.id="dl-caption",s.className="caption",s.textContent="Download",r.append(a,s),r.addEventListener("click",h=>{h.stopPropagation(),h.preventDefault(),ct()});let l=document.createElement("button");l.type="button",l.className="dismiss",l.title="Hide",l.textContent="\xD7",l.addEventListener("click",h=>{h.stopPropagation(),d=window.location.href,S()});let g=document.createElement("div");g.id="dl-popover",g.className="popover",g.innerHTML=`
      <div class="pop-head">
        <span id="dl-pop-title" class="pop-title">Video</span>
        <button id="dl-close-btn" type="button" class="close-btn" aria-label="Close">${lt}</button>
      </div>
      <div class="tabs-bar">
        <div class="tab-group">
          <button type="button" class="tab-btn active" data-tab="video">Video</button>
          <button type="button" class="tab-btn" data-tab="audio">Audio</button>
          <button id="dl-tab-subs" type="button" class="tab-btn" data-tab="subs">Subs</button>
          <button id="dl-tab-thumb" type="button" class="tab-btn" data-tab="thumb">Thumb</button>
        </div>
        <button id="dl-best-btn" type="button" class="best-btn">${M}<span class="btn-lbl">Best</span></button>
      </div>
      <div id="dl-pop-body" class="pop-body"></div>
    `,g.addEventListener("click",h=>h.stopPropagation()),g.querySelector("#dl-close-btn").addEventListener("click",()=>{x=!1,D()}),g.querySelectorAll(".tab-btn").forEach(h=>{h.addEventListener("click",()=>{E=h.dataset.tab,D()})}),i.append(r,l,g),e.append(o,i),document.documentElement.appendChild(n),f=n,m=e,U()}document.addEventListener("click",()=>{x&&(x=!1,D())});function ut(){if(!T()||B)return;let t=document.querySelector(".html5-video-player");t&&(B=new MutationObserver(()=>{V()?S():requestAnimationFrame(v)}),B.observe(t,{attributes:!0,attributeFilter:["class"]}))}function v(){if(!F())return;ut();let t=window.top===window;if(T()&&!I()){S();return}let n=H(),e=ot(),o={title:t?j():"",thumbnail:t?it(e||n[0]):R(e?.poster||""),duration:e&&Number.isFinite(e.duration)?e.duration:0,isDrm:n.some(r=>!!r.mediaKeys),hasVideo:!!e,subtitles:at(n),pageUrl:t?window.location.href:void 0};(t||e)&&A({action:"PAGE_META_UPDATE",...o});let i=n.filter(r=>!P(r));i.length>0&&st(i,{...o,title:o.title||j()}),u&&e?dt(e):S()}window.addEventListener("message",t=>{if(!(t.source!==window||!t.data?.type)){if(t.data.type==="DLOADER_ROUTE_CHANGE"){y=null,N=null,d="",S(),A({action:"CLEAR_TAB_MEDIA",url:t.data.payload?.url||window.location.href});return}if(t.data.type==="DLOADER_YOUTUBE_PLAYER_RAW"){let n=t.data.payload;n?.videoId&&A({action:"REPORT_YOUTUBE_RAW",videoId:n.videoId,playerJsUrl:n.playerJsUrl||"",playerResponse:n.playerResponse});return}t.data.type==="DLOADER_PLATFORM_MEDIA"&&t.data.payload&&A({action:"REPORT_PLATFORM_MEDIA",media:{...t.data.payload,headers:{referer:window.location.href,origin:window.location.origin}}})}}),F()&&(chrome.storage.local.get("dloader_settings",t=>{u=t?.dloader_settings?.inlineButton??O.inlineButton,p=t?.dloader_settings?.skipAdVideos??O.skipAdVideos,v()}),chrome.storage.onChanged.addListener((t,n)=>{if(n==="local"&&t.dloader_settings&&(u=t.dloader_settings.newValue?.inlineButton??!0,p=t.dloader_settings.newValue?.skipAdVideos??!0,u?v():S()),n==="session"&&t.dloader_queue&&N){let o=(t.dloader_queue.newValue||[]).find(i=>i.id===N);if(!o)return;if(o.status==="completed")k("Saved",!0),N=null,setTimeout(()=>k("Download",!1),2200);else if(o.status==="error")k("Error",!1),N=null,setTimeout(()=>k("Download",!1),2500);else if(o.status==="muxing")k("Merging\u2026",!0);else{let i=o.speedBps>0?` \xB7 ${Z(o.speedBps)}`:"";k(`${o.progress||0}%${i}`,!0)}}}),chrome.runtime.onMessage.addListener((t,n,e)=>t?.action==="COLLECT_PAGE_MEDIA"?(v(),e({ok:!0}),!0):!1)),document.addEventListener("play",t=>{t.target?.tagName==="VIDEO"&&requestAnimationFrame(v)},!0),document.addEventListener("loadedmetadata",t=>{t.target?.tagName==="VIDEO"&&requestAnimationFrame(v)},!0),document.addEventListener("loadeddata",t=>{t.target?.tagName==="VIDEO"&&requestAnimationFrame(v)},!0),document.addEventListener("canplay",t=>{t.target?.tagName==="VIDEO"&&requestAnimationFrame(v)},!0);let J=null;typeof MutationObserver<"u"&&document.documentElement&&new MutationObserver(n=>{for(let e of n)for(let o of e.addedNodes)if(o.nodeType===1&&(o.tagName==="VIDEO"||o.querySelector?.("video"))){clearTimeout(J),J=setTimeout(v,250);return}}).observe(document.documentElement,{childList:!0,subtree:!0}),window.addEventListener("scroll",()=>{f&&requestAnimationFrame(U)},{passive:!0}),window.addEventListener("resize",()=>{f&&requestAnimationFrame(U)},{passive:!0}),document.addEventListener("yt-navigate-finish",()=>{y=null,d="",S(),setTimeout(v,700)}),setTimeout(v,900)})();})();
