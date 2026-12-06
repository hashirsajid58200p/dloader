(()=>{var N={themeMode:"dark",inlineButton:!0,threads:8,minSizeBytes:524288};function H(c="dl"){return`${c}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2,8)}`}function I(c){if(!c||!Number.isFinite(c)||c<=0)return"";let b=["B","KB","MB","GB"],a=c,u=0;for(;a>=1024&&u<b.length-1;)a/=1024,u++;let w=u>=2?1:0;return`${a.toFixed(w)} ${b[u]}`}function V(c){return!c||!Number.isFinite(c)||c<=0?"":`${I(c)}/s`}function W(c,b){let a=Number(c)||0;return a>=2160?"2160p 4K":a>=1440?"1440p":a>=1080?"1080p":a>=720?"720p":a>=540?"540p":a>=480?"480p":a>=360?"360p":a>=240?"240p":a>0?`${a}p`:b>=1920?"1080p":b>=1280?"720p":"Auto"}(function(){if(window.__dloaderContentLoaded)return;window.__dloaderContentLoaded=!0;let c=N.inlineButton,b="",a=null,u=null,w=null,B=null,g=!1,L="video",m=null,A=null;function _(){return typeof chrome<"u"&&!!chrome.runtime?.id}function y(t){return _()?new Promise(o=>{try{chrome.runtime.sendMessage(t,e=>{chrome.runtime.lastError?o(null):o(e||null)})}catch{o(null)}}):Promise.resolve(null)}function x(){return window.location.hostname.includes("youtube.com")}function R(){if(!x())return!0;let t=window.location.pathname;return t.startsWith("/watch")||t.startsWith("/shorts/")}function $(){if(!x())return!1;let t=document.querySelector(".html5-video-player");return t?t.classList.contains("ad-showing")||t.classList.contains("ad-interrupting"):!1}function O(){let t=Array.from(document.querySelectorAll("video"));try{let o=document.querySelectorAll('[class*="player"], [id*="player"], media-controller, media-theme, media-player, video-js');for(let e of o)e.shadowRoot&&t.push(...e.shadowRoot.querySelectorAll("video"))}catch{}return Array.from(new Set(t))}function P(t){if(!t||!document.contains(t))return!1;let o=t.getBoundingClientRect();if(o.width<280||o.height<160||o.bottom<=20||o.top>=window.innerHeight-20)return!1;if(x())return!R()||$()?!1:t.classList.contains("html5-main-video")||o.width>=320;if(t.readyState<2&&t.paused&&t.currentTime===0)return!1;let e=t.duration;return!(Number.isFinite(e)&&e>0&&e<5)}function q(t){let o=t.getBoundingClientRect(),e=Number.isFinite(t.duration)?t.duration:0,r=o.width*o.height;return!t.paused&&!t.ended&&(r+=8e5),e>20&&(r+=1e6+e*100),t.currentTime>0&&(r+=1e5),t.classList.contains("html5-main-video")&&(r+=1e7),r}function j(){if(!R()||$())return null;let t=O().filter(P);return t.length===0?null:(t.sort((o,e)=>q(e)-q(o)),t[0])}function M(){if(x()){let e=document.querySelector("ytd-watch-metadata h1, h1.ytd-video-primary-info-renderer");if(e?.textContent?.trim())return e.textContent.trim()}return(document.querySelector('meta[property="og:title"]')?.getAttribute("content")||document.title||"Video").trim().replace(/^\(\d+\)\s*/,"").replace(/\s*[-|•]\s*YouTube$/i,"").trim()||"Video"}function Y(t){if(x()){let o=new URL(window.location.href),e=o.pathname.startsWith("/shorts/")?o.pathname.split("/")[2]:o.searchParams.get("v");if(e)return`https://i.ytimg.com/vi/${e}/hqdefault.jpg`}for(let o of['meta[property="og:image"]','meta[name="twitter:image"]','meta[property="twitter:image"]']){let e=document.querySelector(o)?.getAttribute("content");if(e&&e.startsWith("http"))return e}return t?.poster&&t.poster.startsWith("http")?t.poster:""}function G(t){let o=[],e=new Set;for(let r of t)for(let n of r.querySelectorAll("track[src]")){let s=(n.kind||"subtitles").toLowerCase();s!=="subtitles"&&s!=="captions"||!n.src||!n.src.startsWith("http")||e.has(n.src)||(e.add(n.src),o.push({url:n.src,label:n.label||n.srclang||"Subtitles",lang:n.srclang||""}))}return o}function K(t,o){if(!x())for(let e of t){let r=!!e.mediaKeys,n=[];e.currentSrc&&e.currentSrc.startsWith("http")&&n.push(e.currentSrc),e.src&&e.src.startsWith("http")&&n.push(e.src),e.querySelectorAll("source[src]").forEach(i=>{i.src&&i.src.startsWith("http")&&n.push(i.src)});let s=Array.from(new Set(n));if(s.length===0&&!r)continue;let l=e.videoHeight||0,f=e.videoWidth||0,d=s.map(i=>{let p=i.toLowerCase(),S=p.includes(".m3u8"),k=p.includes(".webm")?"webm":"mp4";return{id:H("fmt"),url:i,height:l,width:f,tier:l>=2160?"4K UHD":l>=1440?"2K QHD":l>=1080?"FHD":l>=720?"HD":l>0?"SD":"",label:l?W(l,f):S?"HLS":k.toUpperCase(),ext:k,protocol:S?"hls":"direct",hasVideo:!0,hasAudio:!0}});y({action:"REPORT_PLATFORM_MEDIA",media:{dedupKey:s[0]?`dom_${s[0].split("?")[0]}`:`dom_drm_${window.location.href}`,sourceUrl:s[0]||window.location.href,host:window.location.hostname.replace(/^www\./,""),title:o.title,thumbnail:o.thumbnail,duration:Number.isFinite(e.duration)?e.duration:0,protocol:d[0]?.protocol||"direct",isDrm:r,headers:{referer:window.location.href,origin:window.location.origin},formats:d,subtitles:o.subtitles}})}}function v(){g=!1,a&&(a.remove(),a=null,u=null,w=null)}function D(){if(!a||!w)return;if(!document.contains(w)||!P(w)){a.style.display="none";return}let t=w.getBoundingClientRect();a.style.display="block";let o=x()?68:12,e=Math.max(o,t.top+12),r=Math.max(12,window.innerWidth-t.right+12);a.style.top=`${e}px`,a.style.right=`${r}px`;let n=u?.getElementById("dl-popover");if(n){n.style.width=`${Math.max(240,Math.min(316,window.innerWidth-r-12))}px`;let s=u.getElementById("dl-pop-body");s&&(s.style.maxHeight=`${Math.max(140,Math.min(260,window.innerHeight-e-165))}px`)}}function h(t,o=!1){if(!u)return;let e=u.getElementById("dl-caption");e&&(e.textContent=t,e.classList.toggle("active",o))}function C(){if(!u)return;let t=u.getElementById("dl-popover");if(!t||(t.classList.toggle("open",g),!g))return;let o=u.getElementById("dl-pop-title"),e=u.getElementById("dl-best-btn"),r=u.getElementById("dl-tab-subs"),n=u.getElementById("dl-pop-body");if(u.querySelectorAll(".tab-btn").forEach(i=>{i.classList.toggle("active",i.dataset.tab===L)}),!m){o.textContent=M(),e.style.display="none",r.style.display="none",n.innerHTML='<div class="empty-msg">Scanning video qualities\u2026</div>';return}if(o.textContent=m.title||M(),m.isDrm&&(!m.formats||m.formats.length===0)){e.style.display="none",r.style.display="none",n.innerHTML=`
        <div class="drm-box">
          <img src="${chrome.runtime.getURL("images/mascot-error.png")}" alt="" />
          <div>
            <div class="drm-title">DRM protected</div>
            <div class="drm-sub">Encrypted stream cannot be downloaded</div>
          </div>
        </div>
      `;return}let s=m.formats||[],l=s.filter(i=>i.hasVideo!==!1),f=s.filter(i=>i.hasVideo===!1),d=m.subtitles||[];if(r.style.display=d.length>0?"inline-flex":"none",L==="subs"&&d.length===0&&(L="video"),e.style.display=l.length>0?"inline-flex":"none",e.onclick=()=>z(m,l[0]),n.replaceChildren(),L==="video"){if(l.length===0){n.innerHTML='<div class="empty-msg">No video qualities found</div>';return}for(let i of l)n.appendChild(U(m,i))}else if(L==="audio"){if(f.length===0){n.innerHTML='<div class="empty-msg">No audio tracks found</div>';return}for(let i of f)n.appendChild(U(m,i))}else if(L==="subs")for(let i of d){let p=document.createElement("div");p.className="fmt-row";let S=document.createElement("div");S.className="fmt-left";let k=document.createElement("span");k.className="fmt-label",k.textContent=i.label||i.lang||"Subtitles";let F=document.createElement("span");F.className="fmt-meta",F.textContent=i.url.toLowerCase().includes(".srt")?"SRT":"VTT",S.append(k,F);let T=document.createElement("button");T.type="button",T.className="fmt-btn",T.textContent="Save",T.addEventListener("click",async()=>{await y({action:"DOWNLOAD_SUBTITLE",title:m.title,subtitle:i}),T.textContent="Saved",setTimeout(()=>{T.textContent="Save"},1500)}),p.append(S,T),n.appendChild(p)}}function U(t,o){let e=document.createElement("div");e.className="fmt-row";let r=document.createElement("div");r.className="fmt-left";let n=document.createElement("span");n.className="fmt-label",n.textContent=o.label||"Auto",r.appendChild(n);let s=[(o.ext||"mp4").toUpperCase()];o.fps>=50&&s.push(`${Math.round(o.fps)}fps`);let l=I(o.sizeBytes||o.estimatedBytes);l&&s.push(l);let f=document.createElement("span");f.className="fmt-meta",f.textContent=s.join(" \xB7 "),r.appendChild(f);let d=document.createElement("button");return d.type="button",d.className="fmt-btn",d.textContent="Save",d.addEventListener("click",()=>z(t,o)),e.append(r,d),e}async function z(t,o){g=!1,C(),h("Starting\u2026",!0);let e=await y({action:"START_DOWNLOAD",media:t,format:o});e?.success?(A=e.jobId,h("0%",!0)):(h("Failed",!1),setTimeout(()=>h("Download",!1),2200))}async function J(){if(g=!g,g){C();let t=await y({action:"GET_MY_TAB_MEDIA"});t?.media&&t.media.length>0&&(m=t.media[0]),C()}else C()}function Q(t){if(b===window.location.href)return;if(w===t&&a){D();return}v(),w=t;let o=document.createElement("div");o.id="dloader-mascot-host",o.style.cssText="position:fixed;z-index:2147483644;pointer-events:auto;";let e=o.attachShadow({mode:"open"}),r=document.createElement("style");r.textContent=`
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
        background: #f05818;
        color: #ffffff;
        border: none;
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
        align-items: center;
        white-space: nowrap;
        transition: background-color 140ms ease;
      }
      .best-btn:hover { background: #dc4c10; }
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
        color: #f2f1ef;
        white-space: nowrap;
        min-width: 62px;
      }
      .fmt-meta {
        font-size: 11px;
        color: #7c7c84;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .fmt-btn {
        height: 26px;
        padding: 0 10px;
        border-radius: 6px;
        background: #f05818;
        color: #ffffff;
        border: none;
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
        flex-shrink: 0;
        transition: background-color 140ms ease, transform 100ms ease;
      }
      .fmt-btn:hover { background: #dc4c10; }
      .fmt-btn:active { transform: scale(0.97); }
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
    `,i.addEventListener("click",p=>p.stopPropagation()),i.querySelector("#dl-close-btn").addEventListener("click",()=>{g=!1,C()}),i.querySelectorAll(".tab-btn").forEach(p=>{p.addEventListener("click",()=>{L=p.dataset.tab,C()})}),n.append(s,d,i),e.append(r,n),document.documentElement.appendChild(o),a=o,u=e,D()}document.addEventListener("click",()=>{g&&(g=!1,C())});function X(){if(!x()||B)return;let t=document.querySelector(".html5-video-player");t&&(B=new MutationObserver(()=>{$()?v():requestAnimationFrame(E)}),B.observe(t,{attributes:!0,attributeFilter:["class"]}))}function E(){if(!_())return;X();let t=window.top===window;if(x()&&!R()){v();return}let o=O(),e=j(),r={title:t?M():"",thumbnail:t?Y(e):e?.poster||"",duration:e&&Number.isFinite(e.duration)?e.duration:0,isDrm:o.some(n=>!!n.mediaKeys),subtitles:G(o),pageUrl:t?window.location.href:void 0};(t||e)&&y({action:"PAGE_META_UPDATE",...r}),o.length>0&&K(o,{...r,title:r.title||M()}),c&&e?Q(e):v()}window.addEventListener("message",t=>{if(!(t.source!==window||!t.data?.type)){if(t.data.type==="DLOADER_ROUTE_CHANGE"){m=null,A=null,b="",v(),y({action:"CLEAR_TAB_MEDIA",url:t.data.payload?.url||window.location.href});return}if(t.data.type==="DLOADER_YOUTUBE_PLAYER_RAW"){let o=t.data.payload;o?.videoId&&y({action:"REPORT_YOUTUBE_RAW",videoId:o.videoId,playerJsUrl:o.playerJsUrl||"",playerResponse:o.playerResponse});return}t.data.type==="DLOADER_PLATFORM_MEDIA"&&t.data.payload&&y({action:"REPORT_PLATFORM_MEDIA",media:{...t.data.payload,headers:{referer:window.location.href,origin:window.location.origin}}})}}),_()&&(chrome.storage.local.get("dloader_settings",t=>{c=t?.dloader_settings?.inlineButton??N.inlineButton,E()}),chrome.storage.onChanged.addListener((t,o)=>{if(o==="local"&&t.dloader_settings&&(c=t.dloader_settings.newValue?.inlineButton??!0,c?E():v()),o==="session"&&t.dloader_queue&&A){let r=(t.dloader_queue.newValue||[]).find(n=>n.id===A);if(!r)return;if(r.status==="completed")h("Saved",!0),A=null,setTimeout(()=>h("Download",!1),2200);else if(r.status==="error")h("Error",!1),A=null,setTimeout(()=>h("Download",!1),2500);else if(r.status==="muxing")h("Merging\u2026",!0);else{let n=r.speedBps>0?` \xB7 ${V(r.speedBps)}`:"";h(`${r.progress||0}%${n}`,!0)}}}),chrome.runtime.onMessage.addListener((t,o,e)=>t?.action==="COLLECT_PAGE_MEDIA"?(E(),e({ok:!0}),!0):!1)),document.addEventListener("play",t=>{t.target?.tagName==="VIDEO"&&requestAnimationFrame(E)},!0),document.addEventListener("loadedmetadata",t=>{t.target?.tagName==="VIDEO"&&requestAnimationFrame(E)},!0),window.addEventListener("scroll",()=>{a&&requestAnimationFrame(D)},{passive:!0}),window.addEventListener("resize",()=>{a&&requestAnimationFrame(D)},{passive:!0}),document.addEventListener("yt-navigate-finish",()=>{m=null,b="",v(),setTimeout(E,700)}),setTimeout(E,900)})();})();
