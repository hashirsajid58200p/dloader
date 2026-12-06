(()=>{var F={themeMode:"dark",inlineButton:!0,threads:8,minSizeBytes:524288};function V(c="dl"){return`${c}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2,8)}`}function I(c){if(!c||!Number.isFinite(c)||c<=0)return"";let b=["B","KB","MB","GB"],a=c,u=0;for(;a>=1024&&u<b.length-1;)a/=1024,u++;let w=u>=2?1:0;return`${a.toFixed(w)} ${b[u]}`}function H(c){return!c||!Number.isFinite(c)||c<=0?"":`${I(c)}/s`}function W(c,b){let a=Number(c)||0;return a>=2160?"2160p 4K":a>=1440?"1440p":a>=1080?"1080p":a>=720?"720p":a>=540?"540p":a>=480?"480p":a>=360?"360p":a>=240?"240p":a>0?`${a}p`:b>=1920?"1080p":b>=1280?"720p":"Auto"}(function(){if(window.__dloaderContentLoaded)return;window.__dloaderContentLoaded=!0;let c=F.inlineButton,b="",a=null,u=null,w=null,B=null,g=!1,L="video",m=null,A=null;function _(){return typeof chrome<"u"&&!!chrome.runtime?.id}function y(e){return _()?new Promise(t=>{try{chrome.runtime.sendMessage(e,o=>{chrome.runtime.lastError?t(null):t(o||null)})}catch{t(null)}}):Promise.resolve(null)}function x(){return window.location.hostname.includes("youtube.com")}function R(){if(!x())return!0;let e=window.location.pathname;return e.startsWith("/watch")||e.startsWith("/shorts/")}function N(){if(!x())return!1;let e=document.querySelector(".html5-video-player");return e?e.classList.contains("ad-showing")||e.classList.contains("ad-interrupting"):!1}function O(){let e=Array.from(document.querySelectorAll("video"));try{let t=document.querySelectorAll('[class*="player"], [id*="player"], media-controller, media-theme, media-player, video-js');for(let o of t)o.shadowRoot&&e.push(...o.shadowRoot.querySelectorAll("video"))}catch{}return Array.from(new Set(e))}function P(e){if(!e||!document.contains(e))return!1;let t=e.getBoundingClientRect();if(t.width<280||t.height<160||t.bottom<=20||t.top>=window.innerHeight-20)return!1;if(x())return!R()||N()?!1:e.classList.contains("html5-main-video")||t.width>=320;if(e.readyState<2&&e.paused&&e.currentTime===0)return!1;let o=e.duration;return!(Number.isFinite(o)&&o>0&&o<5)}function q(e){let t=e.getBoundingClientRect(),o=Number.isFinite(e.duration)?e.duration:0,r=t.width*t.height;return!e.paused&&!e.ended&&(r+=8e5),o>20&&(r+=1e6+o*100),e.currentTime>0&&(r+=1e5),e.classList.contains("html5-main-video")&&(r+=1e7),r}function j(){if(!R()||N())return null;let e=O().filter(P);return e.length===0?null:(e.sort((t,o)=>q(o)-q(t)),e[0])}function k(){if(x()){let o=document.querySelector("ytd-watch-metadata h1, h1.ytd-video-primary-info-renderer");if(o?.textContent?.trim())return o.textContent.trim()}return(document.querySelector('meta[property="og:title"]')?.getAttribute("content")||document.title||"Video").trim().replace(/^\(\d+\)\s*/,"").replace(/\s*[-|•]\s*YouTube$/i,"").trim()||"Video"}function Y(e){if(x()){let t=new URL(window.location.href),o=t.pathname.startsWith("/shorts/")?t.pathname.split("/")[2]:t.searchParams.get("v");if(o)return`https://i.ytimg.com/vi/${o}/hqdefault.jpg`}for(let t of['meta[property="og:image"]','meta[name="twitter:image"]','meta[property="twitter:image"]']){let o=document.querySelector(t)?.getAttribute("content");if(o&&o.startsWith("http"))return o}return e?.poster&&e.poster.startsWith("http")?e.poster:""}function G(e){let t=[],o=new Set;for(let r of e)for(let n of r.querySelectorAll("track[src]")){let s=(n.kind||"subtitles").toLowerCase();s!=="subtitles"&&s!=="captions"||!n.src||!n.src.startsWith("http")||o.has(n.src)||(o.add(n.src),t.push({url:n.src,label:n.label||n.srclang||"Subtitles",lang:n.srclang||""}))}return t}function K(e,t){if(!x())for(let o of e){let r=!!o.mediaKeys,n=[];o.currentSrc&&o.currentSrc.startsWith("http")&&n.push(o.currentSrc),o.src&&o.src.startsWith("http")&&n.push(o.src),o.querySelectorAll("source[src]").forEach(i=>{i.src&&i.src.startsWith("http")&&n.push(i.src)});let s=Array.from(new Set(n));if(s.length===0&&!r)continue;let l=o.videoHeight||0,f=o.videoWidth||0,d=s.map(i=>{let p=i.toLowerCase(),S=p.includes(".m3u8"),M=p.includes(".webm")?"webm":"mp4";return{id:V("fmt"),url:i,height:l,width:f,tier:l>=2160?"4K UHD":l>=1440?"2K QHD":l>=1080?"FHD":l>=720?"HD":l>0?"SD":"",label:l?W(l,f):S?"HLS":M.toUpperCase(),ext:M,protocol:S?"hls":"direct",hasVideo:!0,hasAudio:!0}});y({action:"REPORT_PLATFORM_MEDIA",media:{dedupKey:s[0]?`dom_${s[0].split("?")[0]}`:`dom_drm_${window.location.href}`,sourceUrl:s[0]||window.location.href,host:window.location.hostname.replace(/^www\./,""),title:t.title,thumbnail:t.thumbnail,duration:Number.isFinite(o.duration)?o.duration:0,protocol:d[0]?.protocol||"direct",isDrm:r,headers:{referer:window.location.href,origin:window.location.origin},formats:d,subtitles:t.subtitles}})}}function v(){g=!1,a&&(a.remove(),a=null,u=null,w=null)}function D(){if(!a||!w)return;if(!document.contains(w)||!P(w)){a.style.display="none";return}let e=w.getBoundingClientRect();a.style.display="block";let t=x()?68:12,o=Math.max(t,e.top+12),r=Math.max(12,window.innerWidth-e.right+12);a.style.top=`${o}px`,a.style.right=`${r}px`;let n=u?.getElementById("dl-popover");if(n){n.style.width=`${Math.max(240,Math.min(316,window.innerWidth-r-12))}px`;let s=u.getElementById("dl-pop-body");s&&(s.style.maxHeight=`${Math.max(140,Math.min(260,window.innerHeight-o-165))}px`)}}function h(e,t=!1){if(!u)return;let o=u.getElementById("dl-caption");o&&(o.textContent=e,o.classList.toggle("active",t))}function C(){if(!u)return;let e=u.getElementById("dl-popover");if(!e||(e.classList.toggle("open",g),!g))return;let t=u.getElementById("dl-pop-title"),o=u.getElementById("dl-best-btn"),r=u.getElementById("dl-tab-subs"),n=u.getElementById("dl-pop-body");if(u.querySelectorAll(".tab-btn").forEach(i=>{i.classList.toggle("active",i.dataset.tab===L)}),!m){t.textContent=k(),o.style.display="none",r.style.display="none",n.innerHTML='<div class="empty-msg">Scanning video qualities\u2026</div>';return}if(t.textContent=m.title||k(),m.isDrm&&(!m.formats||m.formats.length===0)){o.style.display="none",r.style.display="none",n.innerHTML=`
        <div class="drm-box">
          <img src="${chrome.runtime.getURL("images/mascot-error.png")}" alt="" />
          <div>
            <div class="drm-title">DRM protected</div>
            <div class="drm-sub">Encrypted stream cannot be downloaded</div>
          </div>
        </div>
      `;return}let s=m.formats||[],l=s.filter(i=>i.hasVideo!==!1),f=s.filter(i=>i.hasVideo===!1),d=m.subtitles||[];if(r.style.display=d.length>0?"inline-flex":"none",L==="subs"&&d.length===0&&(L="video"),o.style.display=l.length>0?"inline-flex":"none",o.onclick=()=>U(m,l[0]),n.replaceChildren(),L==="video"){if(l.length===0){n.innerHTML='<div class="empty-msg">No video qualities found</div>';return}for(let i of l)n.appendChild(z(m,i))}else if(L==="audio"){if(f.length===0){n.innerHTML='<div class="empty-msg">No audio tracks found</div>';return}for(let i of f)n.appendChild(z(m,i))}else if(L==="subs")for(let i of d){let p=document.createElement("div");p.className="fmt-row";let S=document.createElement("div");S.className="fmt-left";let M=document.createElement("span");M.className="fmt-label",M.textContent=i.label||i.lang||"Subtitles";let $=document.createElement("span");$.className="fmt-meta",$.textContent=i.url.toLowerCase().includes(".srt")?"SRT":"VTT",S.append(M,$);let T=document.createElement("button");T.type="button",T.className="fmt-btn",T.textContent="Save",T.addEventListener("click",async()=>{await y({action:"DOWNLOAD_SUBTITLE",title:m.title,subtitle:i}),T.textContent="Saved",setTimeout(()=>{T.textContent="Save"},1500)}),p.append(S,T),n.appendChild(p)}}function z(e,t){let o=document.createElement("div");o.className="fmt-row";let r=document.createElement("div");r.className="fmt-left";let n=document.createElement("span");if(n.className="fmt-label",n.textContent=t.label||"Auto",r.appendChild(n),t.tier&&t.hasVideo!==!1){let i=document.createElement("span");i.className=t.height>=2160?"tier-badge uhd":t.height>=1080?"tier-badge fhd":"tier-badge",i.textContent=t.tier,r.appendChild(i)}let s=[(t.ext||"mp4").toUpperCase()];t.fps>=50&&s.push(`${Math.round(t.fps)}fps`),t.codec&&t.hasVideo!==!1&&s.push(t.codec);let l=I(t.sizeBytes||t.estimatedBytes);l&&s.push(l);let f=document.createElement("span");f.className="fmt-meta",f.textContent=s.join(" \xB7 "),r.appendChild(f);let d=document.createElement("button");return d.type="button",d.className="fmt-btn",d.textContent="Download",d.addEventListener("click",()=>U(e,t)),o.append(r,d),o}async function U(e,t){g=!1,C(),h("Starting\u2026",!0);let o=await y({action:"START_DOWNLOAD",media:e,format:t});o?.success?(A=o.jobId,h("0%",!0)):(h("Failed",!1),setTimeout(()=>h("Download",!1),2200))}async function J(){if(g=!g,g){C();let e=await y({action:"GET_MY_TAB_MEDIA"});e?.media&&e.media.length>0&&(m=e.media[0]),C()}else C()}function Q(e){if(b===window.location.href)return;if(w===e&&a){D();return}v(),w=e;let t=document.createElement("div");t.id="dloader-mascot-host",t.style.cssText="position:fixed;z-index:2147483644;pointer-events:auto;";let o=t.attachShadow({mode:"open"}),r=document.createElement("style");r.textContent=`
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
        background: #e85d2a;
        border-color: #e85d2a;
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
        width: 326px;
        background: #19191b;
        color: #ededed;
        border: 1px solid rgba(255, 255, 255, 0.12);
        border-radius: 12px;
        box-shadow: 0 12px 32px rgba(0, 0, 0, 0.48);
        overflow: hidden;
      }
      .popover.open { display: flex; flex-direction: column; }
      .pop-head {
        padding: 10px 12px;
        border-bottom: 1px solid rgba(255, 255, 255, 0.08);
        display: flex;
        align-items: center;
        gap: 8px;
      }
      .pop-title {
        flex: 1;
        min-width: 0;
        font-size: 12px;
        font-weight: 600;
        color: #ededed;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .best-btn {
        height: 24px;
        padding: 0 9px;
        border-radius: 6px;
        background: #e85d2a;
        color: #ffffff;
        border: none;
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
        align-items: center;
        white-space: nowrap;
      }
      .best-btn:hover { opacity: 0.92; }
      .close-btn {
        width: 24px;
        height: 24px;
        border-radius: 6px;
        background: transparent;
        border: none;
        color: #a1a1a6;
        font-size: 15px;
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: center;
      }
      .close-btn:hover { background: #232325; color: #ededed; }

      .tabs {
        display: flex;
        gap: 4px;
        padding: 8px 12px;
        border-bottom: 1px solid rgba(255, 255, 255, 0.08);
        background: #141415;
      }
      .tab-btn {
        height: 26px;
        padding: 0 10px;
        border-radius: 6px;
        border: 1px solid transparent;
        background: transparent;
        color: #a1a1a6;
        font-size: 12px;
        font-weight: 500;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
      }
      .tab-btn:hover { color: #ededed; }
      .tab-btn.active {
        background: #232325;
        border-color: rgba(255, 255, 255, 0.12);
        color: #ededed;
      }

      .pop-body {
        max-height: 260px;
        overflow-y: auto;
      }
      .pop-body::-webkit-scrollbar { width: 6px; }
      .pop-body::-webkit-scrollbar-thumb { background: rgba(255, 255, 255, 0.16); border-radius: 99px; }

      .fmt-row {
        height: 40px;
        padding: 0 12px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        border-bottom: 1px solid rgba(255, 255, 255, 0.06);
      }
      .fmt-row:last-child { border-bottom: none; }
      .fmt-row:hover { background: #232325; }
      .fmt-left {
        display: flex;
        align-items: center;
        gap: 6px;
        min-width: 0;
        font-variant-numeric: tabular-nums;
      }
      .fmt-label {
        font-size: 12px;
        font-weight: 600;
        color: #ededed;
        white-space: nowrap;
      }
      .tier-badge {
        padding: 1px 5px;
        border-radius: 4px;
        background: #232325;
        border: 1px solid rgba(255, 255, 255, 0.1);
        color: #a1a1a6;
        font-size: 10px;
        font-weight: 600;
        white-space: nowrap;
      }
      .tier-badge.uhd { color: #f2b830; border-color: rgba(242, 184, 48, 0.35); }
      .tier-badge.fhd { color: #e85d2a; border-color: rgba(232, 93, 42, 0.35); }
      .fmt-meta {
        font-size: 11px;
        color: #85858b;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .fmt-btn {
        height: 26px;
        padding: 0 10px;
        border-radius: 6px;
        background: #ededed;
        color: #141415;
        border: none;
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
        flex-shrink: 0;
      }
      .fmt-btn:hover { opacity: 0.9; }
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
    `;let n=document.createElement("div");n.className="wrap";let s=document.createElement("button");s.type="button",s.className="trigger",s.title="Download with Dloader";let l=document.createElement("img");l.className="mascot",l.src=chrome.runtime.getURL("images/mascot-ready.png"),l.alt="Dloader";let f=document.createElement("span");f.id="dl-caption",f.className="caption",f.textContent="Download",s.append(l,f),s.addEventListener("click",p=>{p.stopPropagation(),p.preventDefault(),J()});let d=document.createElement("button");d.type="button",d.className="dismiss",d.title="Hide",d.textContent="\xD7",d.addEventListener("click",p=>{p.stopPropagation(),b=window.location.href,v()});let i=document.createElement("div");i.id="dl-popover",i.className="popover",i.innerHTML=`
      <div class="pop-head">
        <span id="dl-pop-title" class="pop-title">Video</span>
        <button id="dl-best-btn" type="button" class="best-btn">Best MP4</button>
        <button id="dl-close-btn" type="button" class="close-btn" aria-label="Close">\xD7</button>
      </div>
      <div class="tabs">
        <button type="button" class="tab-btn active" data-tab="video">Video</button>
        <button type="button" class="tab-btn" data-tab="audio">Audio</button>
        <button id="dl-tab-subs" type="button" class="tab-btn" data-tab="subs">Subs</button>
      </div>
      <div id="dl-pop-body" class="pop-body"></div>
    `,i.addEventListener("click",p=>p.stopPropagation()),i.querySelector("#dl-close-btn").addEventListener("click",()=>{g=!1,C()}),i.querySelectorAll(".tab-btn").forEach(p=>{p.addEventListener("click",()=>{L=p.dataset.tab,C()})}),n.append(s,d,i),o.append(r,n),document.documentElement.appendChild(t),a=t,u=o,D()}document.addEventListener("click",()=>{g&&(g=!1,C())});function X(){if(!x()||B)return;let e=document.querySelector(".html5-video-player");e&&(B=new MutationObserver(()=>{N()?v():requestAnimationFrame(E)}),B.observe(e,{attributes:!0,attributeFilter:["class"]}))}function E(){if(!_())return;X();let e=window.top===window;if(x()&&!R()){v();return}let t=O(),o=j(),r={title:e?k():"",thumbnail:e?Y(o):o?.poster||"",duration:o&&Number.isFinite(o.duration)?o.duration:0,isDrm:t.some(n=>!!n.mediaKeys),subtitles:G(t),pageUrl:e?window.location.href:void 0};(e||o)&&y({action:"PAGE_META_UPDATE",...r}),t.length>0&&K(t,{...r,title:r.title||k()}),c&&o?Q(o):v()}window.addEventListener("message",e=>{if(!(e.source!==window||!e.data?.type)){if(e.data.type==="DLOADER_ROUTE_CHANGE"){m=null,A=null,b="",v(),y({action:"CLEAR_TAB_MEDIA",url:e.data.payload?.url||window.location.href});return}if(e.data.type==="DLOADER_YOUTUBE_PLAYER_RAW"){let t=e.data.payload;t?.videoId&&y({action:"REPORT_YOUTUBE_RAW",videoId:t.videoId,playerJsUrl:t.playerJsUrl||"",playerResponse:t.playerResponse});return}e.data.type==="DLOADER_PLATFORM_MEDIA"&&e.data.payload&&y({action:"REPORT_PLATFORM_MEDIA",media:{...e.data.payload,headers:{referer:window.location.href,origin:window.location.origin}}})}}),_()&&(chrome.storage.local.get("dloader_settings",e=>{c=e?.dloader_settings?.inlineButton??F.inlineButton,E()}),chrome.storage.onChanged.addListener((e,t)=>{if(t==="local"&&e.dloader_settings&&(c=e.dloader_settings.newValue?.inlineButton??!0,c?E():v()),t==="session"&&e.dloader_queue&&A){let r=(e.dloader_queue.newValue||[]).find(n=>n.id===A);if(!r)return;if(r.status==="completed")h("Saved",!0),A=null,setTimeout(()=>h("Download",!1),2200);else if(r.status==="error")h("Error",!1),A=null,setTimeout(()=>h("Download",!1),2500);else if(r.status==="muxing")h("Merging\u2026",!0);else{let n=r.speedBps>0?` \xB7 ${H(r.speedBps)}`:"";h(`${r.progress||0}%${n}`,!0)}}}),chrome.runtime.onMessage.addListener((e,t,o)=>e?.action==="COLLECT_PAGE_MEDIA"?(E(),o({ok:!0}),!0):!1)),document.addEventListener("play",e=>{e.target?.tagName==="VIDEO"&&requestAnimationFrame(E)},!0),document.addEventListener("loadedmetadata",e=>{e.target?.tagName==="VIDEO"&&requestAnimationFrame(E)},!0),window.addEventListener("scroll",()=>{a&&requestAnimationFrame(D)},{passive:!0}),window.addEventListener("resize",()=>{a&&requestAnimationFrame(D)},{passive:!0}),document.addEventListener("yt-navigate-finish",()=>{m=null,b="",v(),setTimeout(E,700)}),setTimeout(E,900)})();})();
