(()=>{var I={themeMode:"dark",inlineButton:!0,threads:8,minSizeBytes:524288};function j(c="dl"){return`${c}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2,8)}`}function O(c){if(!c||!Number.isFinite(c)||c<=0)return"";let b=["B","KB","MB","GB"],s=c,u=0;for(;s>=1024&&u<b.length-1;)s/=1024,u++;let x=u>=2?1:0;return`${s.toFixed(x)} ${b[u]}`}function W(c){return!c||!Number.isFinite(c)||c<=0?"":`${O(c)}/s`}function z(c,b){let s=Number(c)||0;return s>=2160?"2160p 4K":s>=1440?"1440p":s>=1080?"1080p":s>=720?"720p":s>=540?"540p":s>=480?"480p":s>=360?"360p":s>=240?"240p":s>0?`${s}p`:b>=1920?"1080p":b>=1280?"720p":"Auto"}(function(){if(window.__dloaderContentLoaded)return;window.__dloaderContentLoaded=!0;let c=I.inlineButton,b="",s=null,u=null,x=null,_=null,g=!1,k="video",f=null,C=null;function $(){return typeof chrome<"u"&&!!chrome.runtime?.id}function v(e){return $()?new Promise(n=>{try{chrome.runtime.sendMessage(e,t=>{chrome.runtime.lastError?n(null):n(t||null)})}catch{n(null)}}):Promise.resolve(null)}function y(){return window.location.hostname.includes("youtube.com")}function R(){if(!y())return!0;let e=window.location.pathname;return e.startsWith("/watch")||e.startsWith("/shorts/")}function N(){if(!y())return!1;let e=document.querySelector(".html5-video-player");return e?e.classList.contains("ad-showing")||e.classList.contains("ad-interrupting"):!1}function H(){let e=Array.from(document.querySelectorAll("video"));try{let n=document.querySelectorAll('[class*="player"], [id*="player"], media-controller, media-theme, media-player, video-js');for(let t of n)t.shadowRoot&&e.push(...t.shadowRoot.querySelectorAll("video"))}catch{}return Array.from(new Set(e))}function P(e){if(!e||!document.contains(e))return!1;let n=e.getBoundingClientRect();if(n.width<280||n.height<160||n.bottom<=20||n.top>=window.innerHeight-20)return!1;if(y())return!R()||N()?!1:e.classList.contains("html5-main-video")||n.width>=320;if(e.readyState<2&&e.paused&&e.currentTime===0)return!1;let t=e.duration;return!(Number.isFinite(t)&&t>0&&t<5)}function q(e){let n=e.getBoundingClientRect(),t=Number.isFinite(e.duration)?e.duration:0,i=n.width*n.height;return!e.paused&&!e.ended&&(i+=8e5),t>20&&(i+=1e6+t*100),e.currentTime>0&&(i+=1e5),e.classList.contains("html5-main-video")&&(i+=1e7),i}function Y(){if(!R()||N())return null;let e=H().filter(P);return e.length===0?null:(e.sort((n,t)=>q(t)-q(n)),e[0])}function D(){if(y()){let t=document.querySelector("ytd-watch-metadata h1, h1.ytd-video-primary-info-renderer");if(t?.textContent?.trim())return t.textContent.trim()}return(document.querySelector('meta[property="og:title"]')?.getAttribute("content")||document.title||"Video").trim().replace(/^\(\d+\)\s*/,"").replace(/\s*[-|•]\s*YouTube$/i,"").trim()||"Video"}function G(e){if(y()){let n=new URL(window.location.href),t=n.pathname.startsWith("/shorts/")?n.pathname.split("/")[2]:n.searchParams.get("v");if(t)return`https://i.ytimg.com/vi/${t}/hqdefault.jpg`}for(let n of['meta[property="og:image"]','meta[name="twitter:image"]','meta[property="twitter:image"]']){let t=document.querySelector(n)?.getAttribute("content");if(t&&t.startsWith("http"))return t}return e?.poster&&e.poster.startsWith("http")?e.poster:""}function K(e){let n=[],t=new Set;for(let i of e)for(let o of i.querySelectorAll("track[src]")){let a=(o.kind||"subtitles").toLowerCase();a!=="subtitles"&&a!=="captions"||!o.src||!o.src.startsWith("http")||t.has(o.src)||(t.add(o.src),n.push({url:o.src,label:o.label||o.srclang||"Subtitles",lang:o.srclang||""}))}return n}function J(e,n){if(!y())for(let t of e){let i=!!t.mediaKeys,o=[];t.currentSrc&&t.currentSrc.startsWith("http")&&o.push(t.currentSrc),t.src&&t.src.startsWith("http")&&o.push(t.src),t.querySelectorAll("source[src]").forEach(r=>{r.src&&r.src.startsWith("http")&&o.push(r.src)});let a=Array.from(new Set(o));if(a.length===0&&!i)continue;let l=t.videoHeight||0,m=t.videoWidth||0,d=a.map(r=>{let p=r.toLowerCase(),A=p.includes(".m3u8"),M=p.includes(".webm")?"webm":"mp4";return{id:j("fmt"),url:r,height:l,width:m,tier:l>=2160?"4K UHD":l>=1440?"2K QHD":l>=1080?"FHD":l>=720?"HD":l>0?"SD":"",label:l?z(l,m):A?"HLS":M.toUpperCase(),ext:M,protocol:A?"hls":"direct",hasVideo:!0,hasAudio:!0}});v({action:"REPORT_PLATFORM_MEDIA",media:{dedupKey:a[0]?`dom_${a[0].split("?")[0]}`:`dom_drm_${window.location.href}`,sourceUrl:a[0]||window.location.href,host:window.location.hostname.replace(/^www\./,""),title:n.title,thumbnail:n.thumbnail,duration:Number.isFinite(t.duration)?t.duration:0,protocol:d[0]?.protocol||"direct",isDrm:i,headers:{referer:window.location.href,origin:window.location.origin},formats:d,subtitles:n.subtitles}})}}function E(){g=!1,s&&(s.remove(),s=null,u=null,x=null)}function B(){if(!s||!x)return;if(!document.contains(x)||!P(x)){s.style.display="none";return}let e=x.getBoundingClientRect();s.style.display="block";let n=y()?68:12,t=Math.max(n,e.top+12),i=Math.max(12,window.innerWidth-e.right+12);s.style.top=`${t}px`,s.style.right=`${i}px`;let o=u?.getElementById("dl-popover");if(o){o.style.width=`${Math.max(240,Math.min(316,window.innerWidth-i-12))}px`;let a=u.getElementById("dl-pop-body");a&&(a.style.maxHeight=`${Math.max(140,Math.min(260,window.innerHeight-t-165))}px`)}}function h(e,n=!1){if(!u)return;let t=u.getElementById("dl-caption");t&&(t.textContent=e,t.classList.toggle("active",n))}let S='<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>',Q='<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>',X='<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';function T(){if(!u)return;let e=u.getElementById("dl-popover");if(!e||(e.classList.toggle("open",g),!g))return;let n=u.getElementById("dl-pop-title"),t=u.getElementById("dl-best-btn"),i=u.getElementById("dl-tab-subs"),o=u.getElementById("dl-pop-body");if(u.querySelectorAll(".tab-btn").forEach(r=>{r.classList.toggle("active",r.dataset.tab===k)}),!f){n.textContent=D(),t.style.display="none",i.style.display="none",o.innerHTML='<div class="empty-msg">Scanning video qualities\u2026</div>';return}if(n.textContent=f.title||D(),f.isDrm&&(!f.formats||f.formats.length===0)){t.style.display="none",i.style.display="none",o.innerHTML=`
        <div class="drm-box">
          <img src="${chrome.runtime.getURL("images/mascot-error.png")}" alt="" />
          <div>
            <div class="drm-title">DRM protected</div>
            <div class="drm-sub">Encrypted stream cannot be downloaded</div>
          </div>
        </div>
      `;return}let a=f.formats||[],l=a.filter(r=>r.hasVideo!==!1),m=a.filter(r=>r.hasVideo===!1),d=f.subtitles||[];if(i.style.display=d.length>0?"inline-flex":"none",k==="subs"&&d.length===0&&(k="video"),t.style.display=l.length>0?"inline-flex":"none",l.length>0&&(t.innerHTML=`${S}<span class="btn-lbl">Best ${l[0].label||"MP4"}</span>`,t.onclick=()=>V(f,l[0])),o.replaceChildren(),k==="video"){if(l.length===0){o.innerHTML='<div class="empty-msg">No video qualities found</div>';return}for(let r of l)o.appendChild(U(f,r))}else if(k==="audio"){if(m.length===0){o.innerHTML='<div class="empty-msg">No audio tracks found</div>';return}for(let r of m)o.appendChild(U(f,r))}else if(k==="subs")for(let r of d){let p=document.createElement("div");p.className="fmt-row";let A=document.createElement("div");A.className="fmt-left";let M=document.createElement("span");M.className="fmt-label",M.textContent=r.label||r.lang||"Subtitles";let F=document.createElement("span");F.className="fmt-meta",F.textContent=r.url.toLowerCase().includes(".srt")?"SRT":"VTT",A.append(M,F);let w=document.createElement("button");w.type="button",w.className="fmt-btn",w.title=`Download ${r.label||"subtitles"}`,w.setAttribute("aria-label",w.title),w.innerHTML=S,w.addEventListener("click",async()=>{await v({action:"DOWNLOAD_SUBTITLE",title:f.title,subtitle:r}),w.innerHTML=Q,setTimeout(()=>{w.innerHTML=S},1500)}),p.append(A,w),o.appendChild(p)}}function U(e,n){let t=document.createElement("div");t.className="fmt-row";let i=document.createElement("div");i.className="fmt-left";let o=document.createElement("span");o.className="fmt-label",o.textContent=n.label||"Auto",i.appendChild(o);let a=[(n.ext||"mp4").toUpperCase()];n.fps>=50&&a.push(`${Math.round(n.fps)}fps`);let l=O(n.sizeBytes||n.estimatedBytes);l&&a.push(l);let m=document.createElement("span");m.className="fmt-meta",m.textContent=a.join(" \xB7 "),i.appendChild(m);let d=document.createElement("button");return d.type="button",d.className="fmt-btn",d.title=`Download ${n.label||"video"}`,d.setAttribute("aria-label",d.title),d.innerHTML=S,d.addEventListener("click",()=>V(e,n)),t.append(i,d),t}async function V(e,n){g=!1,T(),h("Starting\u2026",!0);let t=await v({action:"START_DOWNLOAD",media:e,format:n});t?.success?(C=t.jobId,h("0%",!0)):(h("Failed",!1),setTimeout(()=>h("Download",!1),2200))}async function Z(){if(g=!g,g){T();let e=await v({action:"GET_MY_TAB_MEDIA"});e?.media&&e.media.length>0&&(f=e.media[0]),T()}else T()}function ee(e){if(b===window.location.href)return;if(x===e&&s){B();return}E(),x=e;let n=document.createElement("div");n.id="dloader-mascot-host",n.style.cssText="position:fixed;z-index:2147483644;pointer-events:auto;";let t=n.attachShadow({mode:"open"}),i=document.createElement("style");i.textContent=`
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
        width: 344px;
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
        padding: 0 10px;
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
    `;let o=document.createElement("div");o.className="wrap";let a=document.createElement("button");a.type="button",a.className="trigger",a.title="Download with Dloader";let l=document.createElement("img");l.className="mascot",l.src=chrome.runtime.getURL("images/mascot-ready.png"),l.alt="Dloader";let m=document.createElement("span");m.id="dl-caption",m.className="caption",m.textContent="Download",a.append(l,m),a.addEventListener("click",p=>{p.stopPropagation(),p.preventDefault(),Z()});let d=document.createElement("button");d.type="button",d.className="dismiss",d.title="Hide",d.textContent="\xD7",d.addEventListener("click",p=>{p.stopPropagation(),b=window.location.href,E()});let r=document.createElement("div");r.id="dl-popover",r.className="popover",r.innerHTML=`
      <div class="pop-head">
        <span id="dl-pop-title" class="pop-title">Video</span>
        <button id="dl-close-btn" type="button" class="close-btn" aria-label="Close">${X}</button>
      </div>
      <div class="tabs-bar">
        <div class="tab-group">
          <button type="button" class="tab-btn active" data-tab="video">Video</button>
          <button type="button" class="tab-btn" data-tab="audio">Audio</button>
          <button id="dl-tab-subs" type="button" class="tab-btn" data-tab="subs">Subs</button>
        </div>
        <button id="dl-best-btn" type="button" class="best-btn">${S}<span class="btn-lbl">Best</span></button>
      </div>
      <div id="dl-pop-body" class="pop-body"></div>
    `,r.addEventListener("click",p=>p.stopPropagation()),r.querySelector("#dl-close-btn").addEventListener("click",()=>{g=!1,T()}),r.querySelectorAll(".tab-btn").forEach(p=>{p.addEventListener("click",()=>{k=p.dataset.tab,T()})}),o.append(a,d,r),t.append(i,o),document.documentElement.appendChild(n),s=n,u=t,B()}document.addEventListener("click",()=>{g&&(g=!1,T())});function te(){if(!y()||_)return;let e=document.querySelector(".html5-video-player");e&&(_=new MutationObserver(()=>{N()?E():requestAnimationFrame(L)}),_.observe(e,{attributes:!0,attributeFilter:["class"]}))}function L(){if(!$())return;te();let e=window.top===window;if(y()&&!R()){E();return}let n=H(),t=Y(),i={title:e?D():"",thumbnail:e?G(t):t?.poster||"",duration:t&&Number.isFinite(t.duration)?t.duration:0,isDrm:n.some(o=>!!o.mediaKeys),subtitles:K(n),pageUrl:e?window.location.href:void 0};(e||t)&&v({action:"PAGE_META_UPDATE",...i}),n.length>0&&J(n,{...i,title:i.title||D()}),c&&t?ee(t):E()}window.addEventListener("message",e=>{if(!(e.source!==window||!e.data?.type)){if(e.data.type==="DLOADER_ROUTE_CHANGE"){f=null,C=null,b="",E(),v({action:"CLEAR_TAB_MEDIA",url:e.data.payload?.url||window.location.href});return}if(e.data.type==="DLOADER_YOUTUBE_PLAYER_RAW"){let n=e.data.payload;n?.videoId&&v({action:"REPORT_YOUTUBE_RAW",videoId:n.videoId,playerJsUrl:n.playerJsUrl||"",playerResponse:n.playerResponse});return}e.data.type==="DLOADER_PLATFORM_MEDIA"&&e.data.payload&&v({action:"REPORT_PLATFORM_MEDIA",media:{...e.data.payload,headers:{referer:window.location.href,origin:window.location.origin}}})}}),$()&&(chrome.storage.local.get("dloader_settings",e=>{c=e?.dloader_settings?.inlineButton??I.inlineButton,L()}),chrome.storage.onChanged.addListener((e,n)=>{if(n==="local"&&e.dloader_settings&&(c=e.dloader_settings.newValue?.inlineButton??!0,c?L():E()),n==="session"&&e.dloader_queue&&C){let i=(e.dloader_queue.newValue||[]).find(o=>o.id===C);if(!i)return;if(i.status==="completed")h("Saved",!0),C=null,setTimeout(()=>h("Download",!1),2200);else if(i.status==="error")h("Error",!1),C=null,setTimeout(()=>h("Download",!1),2500);else if(i.status==="muxing")h("Merging\u2026",!0);else{let o=i.speedBps>0?` \xB7 ${W(i.speedBps)}`:"";h(`${i.progress||0}%${o}`,!0)}}}),chrome.runtime.onMessage.addListener((e,n,t)=>e?.action==="COLLECT_PAGE_MEDIA"?(L(),t({ok:!0}),!0):!1)),document.addEventListener("play",e=>{e.target?.tagName==="VIDEO"&&requestAnimationFrame(L)},!0),document.addEventListener("loadedmetadata",e=>{e.target?.tagName==="VIDEO"&&requestAnimationFrame(L)},!0),window.addEventListener("scroll",()=>{s&&requestAnimationFrame(B)},{passive:!0}),window.addEventListener("resize",()=>{s&&requestAnimationFrame(B)},{passive:!0}),document.addEventListener("yt-navigate-finish",()=>{f=null,b="",E(),setTimeout(L,700)}),setTimeout(L,900)})();})();
