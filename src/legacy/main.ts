// @ts-nocheck
import { installWinterSnow } from "./winter";
import { answerInvite, christmasSeason, rememberTheme, shouldInvite, themeBeforeWinter } from "./season";
import { portrait, respondToGit } from "../tama/portrait";
import { installVisits } from "../tama/visits";
import { painted } from "../tama/painted";
import poster from "../tama/portrait.webp";
import winterPoster from "../tama/portrait-winter.webp";
import { resolver } from "../islands/resolver/resolver.svelte.ts";
import { bisectCtrl } from "../islands/bisect/bisect.svelte.ts";
import { cmdkCtrl } from "../islands/cmdk/cmdk.svelte.ts";
import { detailCtrl } from "../islands/detail/detail.svelte.ts";
import { bisectDrawerCtrl } from "../islands/bisectdrawer/bisectdrawer.svelte.ts";
import { loadSettings, saveSettings, pruneSnapshotsPerPolicy, applyPersistedTamaSkin, applyPersistedTamaMotion } from "../islands/settings/settings.svelte.ts";
import { sidebarCtrl } from "../islands/sidebar/sidebar.svelte.ts";
import { workdirCtrl } from "../islands/workdir/workdir.svelte.ts";
import { detailPanelCtrl } from "../islands/detailpanel/detailpanel.svelte.ts";
import { commitMenuCtrl } from "../islands/commitmenu/commitmenu.svelte.ts";
import { snapshotPreviewCtrl } from "../islands/snapshotpreview/snapshotpreview.svelte.ts";
import { submoduleNavCtrl } from "../islands/submodulenav/submodulenav.svelte.ts";
import { ribbonTickFracs, RIBBON_TOP_FRAC, RIBBON_BOT_FRAC, RIBBON_MIN_TICK_PX } from "./ribbon.ts";
import { BranchTrace } from "./branchtrace.ts";
import { displayChips } from "./reforder.ts";
import { shouldOfferStashUndo } from "./undoflow.ts";
import { LruCache } from "./graphcache.ts";
import { FoldIndex, expandedFor, addExpanded, clearExpanded, mustFullReload, jumpPlan, foldRange, expandReselect, resolveReselect, commitsIn } from "./folds.ts";
import { clampResize, dragCeiling } from "./resize.ts";
import { repoTabsCtrl } from "../islands/repotabs/repotabs.svelte.ts";
import { contextMenuCtrl } from "../islands/contextmenu/contextmenu.svelte.ts";
import { repoSummaryCtrl } from "../islands/reposummary/reposummary.svelte.ts";
import { pluginHooksCtrl } from "../islands/pluginhooks/pluginhooks.svelte.ts";
import { syncProgressCtrl } from "../islands/syncprogress/syncprogress.svelte.ts";
import { tamaConfirmCtrl } from "../islands/tamaconfirm/tamaconfirm.svelte.ts";
// Hidden Easter egg — see its own header doc + this file's click-counter
// right after gaze()/the idle-sleep interval below.
import { tamaGalleryCtrl } from "../islands/tamagallery/tamagallery.svelte.ts";
// Typed client for the one raw `tinvoke()` call below that needs it
// (globalUndo()'s stash-undo branch) — see that function's own comment for
// why only that branch uses it instead of another `tinvoke()`.
import { commands } from "../ipc/bindings";
import { dlog } from "../devlog";
// TamaMascot.set() below plays a short synthesized chime on a real state
// change via STATE_SOUND — see sound.ts's own header for why this is a leaf
// module main.ts imports FROM, never the reverse.
import { playTamaSound, STATE_SOUND, setVoicePitch } from "./sound.ts";
// i18n for the vanilla top-bar/loading chrome. This module isn't Svelte-
// reactive, so t() is called imperatively (applyStaticI18n below + the busy
// labels in doFetch/doPull/doPush) and re-run on i18nEvents "change".
import { t, be, beReject, locale, i18nEvents } from "@/i18n/i18n.svelte.ts";
import { shortcutParams } from "@/keymap/label.ts";
import { fitEllipsis } from "./fitellipsis.ts";
import { registerPluginLanguages as mergePluginLanguages, resolveLangFromMap } from "./pluginGrammars.ts";
"use strict";
const $=(s,r=document)=>r.querySelector(s), $$=(s,r=document)=>[...r.querySelectorAll(s)];
const TAU=Math.PI*2;
// No fallback needed here: a rendered element's resolved fontFamily is never
// empty. FONT_MONO below is a different case — see its note.
const FONT_UI=getComputedStyle(document.body).fontFamily;
// The canvas's fixed-width face, read from the SAME --mono the DOM uses rather
// than hardcoded separately at each call site below, so the graph and the DOM
// diff view stop disagreeing about what "monospace" means.
//
// The fallback is not belt-and-braces: an empty custom property composes to
// "11px ", which a canvas rejects SILENTLY — ctx.font keeps whatever was set
// last, so the sha would quietly render in the UI face with nothing thrown.
//
// Read ONCE, at module load. That is safe only while --mono stays a single
// unscoped declaration: this const sits outside readTheme()'s re-read path, and
// a language switch only repaints. Scoping --mono per theme or per locale means
// re-reading it here too.
//
// A consistency fix, not a coverage one — as long as --mono names no CJK or
// Hangul family (it doesn't today), non-Latin glyphs come from Blink's
// per-character system fallback regardless; measured, 个 is the same width under
// the old stack, the new one, and a deliberately nonexistent family. Adding one
// would change that, and this note with it.
//
// Not free, either: wherever the named faces are installed, the sha column
// moves off the generic monospace face onto the first of them and gets slightly
// wider. That is every stock Windows box (Windows Terminal ships Cascadia
// Code), and any Linux box carrying cascadia-code or the MS core fonts; macOS
// resolved ui-monospace to SF Mono under the old stack already, so it is
// unchanged. AUTHOR_GUTTER reserves enough for the wider sha — nothing
// collides — but it is a visible restyle, not a no-op.
const FONT_MONO=getComputedStyle(document.documentElement).getPropertyValue("--mono").trim()||"ui-monospace,monospace";
const app=$("#app");

// Small icons reuse a Blender render. Only the rotatable portraits use GL.
const stillsOf=image=>Object.fromEntries(Object.keys(painted).map(key=>[key,image]));
const stills=stillsOf(poster), winterStills=stillsOf(winterPoster);
const isWinter=()=>document.documentElement.dataset.theme==="winter";
let TAMA_IMG=stills;
let modelMode=true;

/* ============================================================
   1) DESIGN TOKENS the canvas paints with (kept in sync w/ CSS)
   ============================================================ */
const NCOL=7;
const LANE_COLORS=new Array(NCOL).fill("#888");
let theme={bg:"#14100A",panel:"#221B12",elevated:"#31281A",border:"#4C3E2A",text:"#FBF3E2",muted:"#BBAB8E",accent:"#F5B843",accent2:"#88CFBA",warning:"#F2923E",success:"#A6D66C",danger:"#F2715B"};
// Bumped on every theme read so the scroll-blit buffer key (see tick()) forces a
// full re-render before blitting pixels rendered in the OLD theme's colours.
let themeEpoch=0;
function readTheme(){
  const cs=getComputedStyle(document.documentElement), v=n=>cs.getPropertyValue(n).trim();
  ["bg","panel","elevated","border","text","muted","accent","accent2","warning","success","danger"].forEach(k=>{const c=v("--"+k);if(c)theme[k]=c;});
  for(let i=0;i<NCOL;i++){const c=v("--l"+i);if(c)LANE_COLORS[i]=c;}
  themeEpoch++;
  if(typeof dirty!=="undefined")dirty=true;
}
const PADX=18, ROW_H_BASE=26, LANE_W_BASE=14, DOT_R_BASE=4.6;
// Per-row branch-colour tag + recessed graph channel (see draw()). BAR_W = the
// solid left-edge branch bar's width; WASH_ALPHA = the faint whole-row tint in
// the same lane colour; CHANNEL_ALPHA = how much the lane trough [0,tx) is
// darkened vs the message column; DIVIDER_ALPHA = the hairline between them.
// All four are read straight by draw() — tweak the look here.
const BRANCH_BAR_W=3, BRANCH_WASH_ALPHA=0.17, BRANCH_BAR_ALPHA=0.95, GRAPH_CHANNEL_ALPHA=0.20, GRAPH_DIVIDER_ALPHA=0.6, BRANCH_ROW_GAP=3;
// Dedicated left BRANCH / TAG column, the opt-in alternative
// to the default inline-before-the-subject layout (graphLabelLayout setting —
// see setGraphLabelLayout): ref labels live in a fixed left gutter
// [0,branchColW) instead of inline, so the message column stays clean and
// branch names align in one scannable strip. Width is ~14% of the graph,
// clamped to [MIN,MAX]; like the inline layout, it still collapses to 0 when
// the window is too narrow to spare a column. BRANCH_PAD_L is the label's left
// inset inside the gutter.
const BRANCH_COL_MIN=96, BRANCH_COL_MAX=260, BRANCH_PAD_L=12, COL_HANDLE=5, MIN_GRAPH_W=32;
// The branch-colour bar that marks each row's branch just inside the message
// column: RBAR_INSET px right of the graph|message divider, then MSG_TEXT_PAD px
// in total before the message text begins — so the bar reads as separated from
// both the graph and the text (see draw()'s tag pass). MSG_TEXT_PAD does double
// duty in inline layout: it's also the gap left after the last inline chip (or
// its "+N" pill) before the subject starts, same breathing room the bar gets
// in column layout (see draw()'s inline chip pass).
const RBAR_INSET=2, MSG_TEXT_PAD=11;
// Hard length caps against pathological input. Line/commit COUNT is capped
// upstream, but a single string's LENGTH is not: a commit summary can be an
// arbitrarily long pasted paragraph, and a diff line can be a whole minified
// file on one line. Both feed synchronous main-thread work — the canvas label
// truncation is O(len) per row per frame (worst case O(len^2)) and highlight()
// is O(len) with its output injected via {@html} — so without a cap a single
// pathological string freezes the WKWebView main thread hard enough to force a
// quit. No readable label/line approaches these; longer is truncated to fit.
const LABEL_MAX=220, HIGHLIGHT_MAX=4000;
// How strongly to fade commits already in the current branch (ancestors of HEAD,
// flagged by the backend graph walk) — a bg-colour wash at this alpha over those
// rows, so un-merged work stands out. Gentle enough to keep the faded history
// readable.
const ANCESTOR_DIM_ALPHA=0.34;
// While a branch/tag label is hovered, rows NOT in that branch's history get a
// stronger wash than the ancestor dim, so the branch reads as one lit path.
// BRANCH_HI_DELAY_MS keeps a pointer just passing over labels from flashing it.
const BRANCH_HI_DIM_ALPHA=0.62, BRANCH_HI_DELAY_MS=140;
// Right-edge gutter reserved for the sha (was the ONLY thing living there —
// hence the old bare "96") plus the author-name preview added alongside it
// (see draw()'s row loop / authorOf() above): 96 for the sha itself, 8px gap,
// 100px budget for the (truncated) author name.
const AUTHOR_GUTTER=96+8+100;
// Smallest width draw() will ever leave for the subject/chips column before
// the right-anchored author/sha fields start — see draw()'s own comment on
// clamping `tx` against it. Below this, text stops being legible anyway; the
// point is bounding how far `tx` can be pushed by an extremely wide stretch
// of history, not fitting more text in.
const MIN_SUBJECT_W=40;

/* ============================================================
   2) SYNTHETIC DAG — Structure-of-Arrays, seeded & deterministic.
      Replace generateGraph() with a libgit2-fed topo layout later;
      draw() only ever touches the visible row window, so cost is
      O(visible rows), never O(N). This is the M0 perf story.
   ============================================================ */
let G=null;
/* When running inside Tauri, BACKEND holds the real graph payload from Rust —
   grown incrementally as "graph-batch" events stream in (see
   startGraphStream()/onGraphBatch() below), never one big blob from a single
   load_graph response anymore; when null (e.g. opened in a plain browser for
   design work) the synthetic generator below is used instead, so this file
   works in both places. */
let BACKEND=null;
// The request id (THIS file's own monotonic counter — see
// startGraphStream()'s own doc comment for why it's caller-owned, not
// server-generated) for whichever stream is CURRENTLY meant to be populating
// BACKEND. A batch whose own `generation` doesn't match this is stale
// (superseded by a later startGraphStream() call — repo switch, manual
// refresh, a "repo-changed" reload) and must be silently dropped rather than
// corrupting the graph that's actually current.
let graphGeneration=0;
// Set by reloadGraph() when it wants the previously-selected row/pinned
// workdir row restored once the CURRENT stream finishes (see
// onGraphBatch()'s own `done` handling) — a fresh openRepo() never sets this,
// since there's nothing to restore on a brand new open.
// Shapes: {sha} (reloadGraph's preserved selection), {workdir:true}, or
// {oid, after, center?, fold?} — a full-oid target set by goToOid/expandFold
// (or by reloadGraph for a selected fold row, fold:true), joined on
// BACKEND.oids rather than the 7-char sha, and only honoured by a stream
// whose generation is > `after` (one started after the expand, so the commit
// is on its own row — an older in-flight stream still has it folded).
// center:false re-selects without scrolling, so expandFold's viewport anchor
// (pendingAnchor) is the last word. folds.ts's Reselect/resolveReselect.
let pendingReselect=null;
// expandFold's viewport anchor: keep the expanded run's first member at the
// same screen offset the fold row had. {oid, offset, after} where offset is
// the row's top minus scrollTop at click time. Applied by onGraphBatch in the
// batch that delivers `oid` (the run is emitted exactly where the fold was) of
// a stream newer than `after`, dropped at that stream's `done` if it never
// came. Same lifetime rules as pendingReselect.
let pendingAnchor=null;
// Keep-old-rows-until-first-batch (see startGraphStream's keepRows / reloadGraph).
// A same-repo full reload (Undo, reset HEAD, pull, …) used to empty BACKEND/G
// the instant it started, so a big repo (CPython: ~2s to its first batch) showed
// a BLANK canvas — only the pinned header — until rows streamed back in. Now the
// fresh, empty BACKEND waits here as {gen, backend} while the OLD rows stay on
// screen (dimmed, and #cv ignores the pointer — see .graph-stale in index.html —
// so a click can't select a commit the reload is about to drop); onGraphBatch()
// swaps it in on this generation's FIRST batch, in the same task that appends
// that batch, so no empty frame is ever painted. null when nothing is held.
let heldRows=null;
function setGraphStale(on){
  cv.classList.toggle("graph-stale", on);
  if(on){ state.hoverRow=-1; showLabelTip(null); setBranchHi(-1); dirty=true; }
}
// Forget a held swap without applying it — openRepo()/bootEmpty() replace the
// graph wholesale themselves, so a pending same-repo swap must not outlive them.
function dropHeldRows(){ if(heldRows){ heldRows=null; setGraphStale(false); } }
// Apply the held swap now: the fresh BACKEND goes live and loadGraph(0) resets
// G/selection/scroll exactly as reloadGraph() used to do up front.
function swapInHeldRows(){
  BACKEND=heldRows.backend; heldRows=null; setGraphStale(false);
  loadGraph(0);
}
export let CUR_REPO=null;   // absolute path of the open repo; commit_detail(path, sha) needs it — exported (live binding) for the Svelte islands via bridge.ts
const IN_TAURI = !!(window.__TAURI__ && window.__TAURI__.core);
// Rejections are RESOLVED here, at the one seam every raw command call in
// this file passes through. A command declared `Result<_, String>` rejects
// with that string, so a keyed backend error reaches `.catch` as
// "i18n:<key>\x1f..." and every handler that prints it prints the plumbing
// -- which is what #186 looked like. Doing it here rather than at each of
// the 15 call sites means a new one cannot forget. beReject only touches
// strings, so an Error rejection keeps its stack for console.error.
const tinvoke = (cmd, args={}) => window.__TAURI__.core.invoke(cmd, args).catch(e => { throw beReject(e); });
let undoBusy=false;
function relTime(t){ let s=Math.max(0,Math.floor(Date.now()/1000-t));
  if(s<60)return s+"s ago"; let m=(s/60)|0; if(m<60)return m+"m ago"; let h=(m/60)|0; if(h<24)return h+"h ago";
  let d=(h/24)|0; if(d<30)return d+"d ago"; let mo=(d/30)|0; if(mo<12)return mo+"mo ago"; return ((mo/12)|0)+"y ago"; }
// Absolute counterpart to relTime() above — "X ago" alone doesn't answer
// "which actual day/time was this", so the detail panel shows both side by
// side (see detail.svelte.ts's commitMeta()). Viewer's local timezone/locale,
// same as every other absolute-date spot in the app already does inline
// (Sidebar.svelte/FilterRepo.svelte/Plumbing.svelte's `new
// Date(ts*1000).toLocaleString()` tooltips) — this is just that same
// convention pulled out somewhere shared, since detail.svelte.ts needs it too.
function absTime(t){ return new Date(t*1000).toLocaleString(); }
function mulberry32(a){return function(){a|=0;a=a+0x6D2B79F5|0;let t=Math.imul(a^a>>>15,1|a);t=t+Math.imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/4294967296;};}
const MSGS=["Refactor lane allocator","Fix off-by-one in viewport cull","Add DPR-correct resize","Merge branch 'feat/snapshot-ui'","Cache typed arrays across frames","Throttle hover hit-test","Batch edges by lane colour","Seal backup ref before undo","Tidy scrollbar drag math","Bench: 10k in 0.7s","Curved merge edges","Pause mascot on interaction","WIP: comet trails","Guard filter-repo behind typed confirm","Reflow visible rows on rewind","Wire login form to API","Add rate limiting to token store","Extract swimlane module","Teach bisect to read BISECT_LOG","rerere: reuse recorded resolution"];
function hhex(r){ if(BACKEND)return BACKEND.rows[r]?BACKEND.rows[r].sha:"";
  let h=(Math.imul(r^0x9e3779b9,2654435761))>>>0;return("0000000"+h.toString(16)).slice(-7);}
function msgOf(r){ if(BACKEND)return BACKEND.rows[r]?BACKEND.rows[r].subject:"";
  return r===0?"Head of main — you are here":MSGS[(Math.imul(r,2246822519)>>>4)%MSGS.length];}
// Author name preview next to each row's own sha (see draw()'s row loop) —
// same dual-mode "real BACKEND field, or a synthetic deterministic pick"
// shape as hhex/msgOf above. AUTHORS itself is declared further down this
// file (a `const`, not hoisted) — safe to reference here anyway since this
// function's BODY only actually runs from draw()'s row loop, well after the
// whole module (AUTHORS included) has finished evaluating; same reasoning
// this file's own bridge.ts already documents for its live re-exports.
function authorOf(r){ if(BACKEND)return BACKEND.rows[r]?BACKEND.rows[r].an.n:"";
  return AUTHORS[(Math.imul(r,2654435761)>>>5)%AUTHORS.length].n;}
function fakeAgo(r){const m=r*2+3;return m<60?m+"m":m<1440?Math.floor(m/60)+"h":Math.floor(m/1440)+"d";}

function generateGraph(N){
  const rng=mulberry32(0xC0FFEE^N);
  const commitLane=new Int16Array(N), commitColor=new Uint8Array(N), isMerge=new Uint8Array(N);
  const gaps=new Array(N); for(let i=0;i<N;i++) gaps[i]=[];
  const slotColor=[0]; let nextColor=1, forceLane=-1;
  const firstFree=()=>{let l=0;while(slotColor[l]!==undefined&&slotColor[l]!==-1)l++;return l;};
  for(let r=0;r<N;r++){
    const occ=[]; for(let l=0;l<slotColor.length;l++) if(slotColor[l]>=0) occ.push(l);
    if(occ.length===0){slotColor[0]=0;occ.push(0);}
    let cl;
    if(forceLane>=0&&slotColor[forceLane]>=0){cl=forceLane;forceLane=-1;}
    else cl=(rng()<0.6)?occ[0]:occ[(rng()*occ.length)|0];
    commitLane[r]=cl; commitColor[r]=slotColor[cl];
    const canFork=r<N-3&&occ.length<7, doFork=canFork&&rng()<0.06;
    let convLane=-1;
    if(!doFork&&occ.length>1&&r<N-2&&rng()<0.05){const cand=occ.filter(l=>l!==cl&&l!==0);if(cand.length)convLane=cand[(rng()*cand.length)|0];}
    const forkLane=doFork?firstFree():-1;
    for(let i=0;i<occ.length;i++){const l=occ[i];
      if(l===convLane) gaps[r].push({top:l,bottom:cl,color:slotColor[l]});
      else gaps[r].push({top:l,bottom:l,color:slotColor[l]});}
    if(forkLane>=0){isMerge[r]=1;const c=(nextColor++)%NCOL;slotColor[forkLane]=c;gaps[r].push({top:cl,bottom:forkLane,color:c});}
    if(convLane>=0){slotColor[convLane]=-1;forceLane=cl;}
  }
  let total=0; for(let r=0;r<N;r++) total+=gaps[r].length;
  const gapStart=new Int32Array(N+1), gapTop=new Int16Array(total), gapBot=new Int16Array(total), gapColor=new Uint8Array(total);
  let idx=0; for(let r=0;r<N;r++){gapStart[r]=idx;const a=gaps[r];for(let j=0;j<a.length;j++){gapTop[idx]=a[j].top;gapBot[idx]=a[j].bottom;gapColor[idx]=a[j].color;idx++;}}
  gapStart[N]=idx;
  const BR=["feat/inline-diff","fix/lane-cull","topic/rerere","exp/canvas2","ci/bench","feat/snapshot-ui"];
  const refs=new Array(N).fill(null); refs[0]={label:"main",kind:"head"};
  for(let r=40;r<N;r+=380+((r*131)%520)) refs[r]={label:"v0."+(1+((r/1400)|0))+"."+((r/220)%9|0),kind:"tag"};
  let bn=0; for(let r=1;r<N;r++){if(commitLane[r]>0&&!refs[r]&&r%223===0&&bn<48){refs[r]={label:BR[bn%BR.length],kind:"branch"};bn++;}}
  // allRefs mirrors refs above (a 0- or 1-element array) EXCEPT at row 40,
  // deliberately seeded with a second co-located tag — the one place this
  // synthetic dataset actually exercises the "more than one ref per commit"
  // case, so the Settings "show all tags" toggle has something real to
  // demo in browser design mode (refs[40] itself stays single-element, so
  // the setting OFF still shows exactly one chip there, matching a fresh repo).
  const allRefs=refs.map(r=>r?[r]:[]);
  if(refs[40]) allRefs[40]=[refs[40],{label:"v0.2.9-rc1",kind:"tag"}];
  // Design-mode showcase rows for the chip forms: a synced head (main +
  // origin/main merge into one [🖥☁ main] chip), a synced plain branch, and a
  // DIVERGED pair (local and origin tips on different commits, two rows apart)
  // so the local-vs-remote distinction is visible without a real repo. Rows
  // 12/20/26 sit below the first generated tag (r=40) and below the first
  // generated branch (r%223===0), so they avoid colliding with generated refs.
  // Row 0 is the opposite: it deliberately RIDES the generated head ref
  // (refs[0] above) rather than dodging it, so main + origin/main demo the
  // merged head chip on the one row that's guaranteed to carry "head".
  if(N>30){
    allRefs[0]=[...allRefs[0],{label:"origin/main",kind:"remote"}];
    allRefs[12]=[{label:"release/2.1",kind:"branch"},{label:"origin/release/2.1",kind:"remote"}];
    refs[12]=allRefs[12][0];
    allRefs[20]=[{label:"feat/inline-labels",kind:"branch"}]; refs[20]=allRefs[20][0];
    allRefs[26]=[{label:"origin/feat/inline-labels",kind:"remote"}]; refs[26]=allRefs[26][0];
  }
  const snapRows=[]; const snapTs={};
  for(let r=6;r<N;r+=38+((r*97)%46)){snapRows.push(r);snapTs[r]=fakeAgo(r);}
  // High-water mark of lane slots ever allocated — slotColor's length only
  // ever grows (a freed slot, marked -1, gets REUSED via firstFree(), not
  // shrunk away), same "running max, never decreases" property Rust's own
  // LayoutBuilder.lane_count tracks for the real backend (see model.rs's
  // GraphBatch.laneCount). recomputeLayout() reads this to size panning
  // range — without it here, G.laneCount was undefined in design mode,
  // turning state.maxPanX into NaN.
  const laneCount=slotColor.length;
  return {N,commitLane,commitColor,isMerge,gapStart,gapTop,gapBot,gapColor,refs,allRefs,snapRows,snapTs,laneCount};
}

/* ============================================================
   3) RENDER STATE
   ============================================================ */
const cv=$("#cv"), wrap=$("#canvasWrap");
const vctx=cv.getContext("2d");   // the VISIBLE canvas's context (final composite + overlays)
// Offscreen content buffer for scroll-blit (see tick()/blitScroll()): the
// scrollable graph is rendered into `oc`, then present() copies it to `cv`.
// A pure vertical scroll copies the already-rendered pixels shifted by the
// delta and re-renders only the newly-exposed strip — keeping full detail
// (readable text) while scrolling, which a full per-frame re-render (~70ms on
// the software-rasterised dev webview) can't. `ctx` is a LET that renderContent()
// temporarily points at octx so all the existing per-row drawing paints
// offscreen unchanged; present()/overlays leave it at the visible vctx.
const oc=document.createElement("canvas"), octx=oc.getContext("2d");
let ctx=vctx;
const layout={zoom:1,rowH:ROW_H_BASE,laneW:LANE_W_BASE,dotR:DOT_R_BASE,chipFont:"11px "+FONT_UI,contentH:0,branchColW:0};
// panX/panTarget/maxPanX: HORIZONTAL counterpart to scrollTop/scrollTarget/
// maxScroll above — a repo with an extremely wide stretch of history (many
// simultaneously open branch lanes, e.g. hundreds of concurrently active
// lanes in a real large project's full history) can need far more width than
// any real window has; without a way to pan sideways, lanes past the visible
// edge were simply unreachable, AND (see draw()'s own comment on tx) forced
// the subject/author/sha text into an ever-shrinking sliver until it
// started rendering on top of itself. Same eased-toward-target tick()
// treatment as scrollTop.
const state={scrollTop:0,scrollTarget:0,maxScroll:0,panX:0,panTarget:0,maxPanX:0,selectedRow:-1,hoverRow:-1,drag:null,pointerActive:false,isInteracting:false,stress:false,selectAlpha:0,hoverAlpha:0};
// Row-highlight fade: eased toward its target each tick() (see the
// scrollTop lerp just below tick's own definition for the same recipe) so
// selecting/hovering a row fades the tint in instead of snapping to full
// alpha — purely a canvas-side effect since the graph has no DOM/CSS to
// transition. Checked once, like TamaMascot's own `this.reduced` (this file
// has no live matchMedia listener anywhere, by the same precedent).
const REDUCE_MOTION=matchMedia("(prefers-reduced-motion:reduce)").matches;
const view={cssW:0,cssH:0,dpr:1,renderDpr:1};
const perf={last:performance.now(),frames:0,accum:0,fps:0,lastDrawMs:0};
// One measurer for every truncation site, closing over the module-level `ctx`
// so it always measures with whatever canvas/font is current. Defined once
// rather than per call: these run per visible row, per frame.
const measureCtx=(t)=>ctx.measureText(t).width;
let dirty=true, lastInteracting=false, lowRes=false, pendingClear=false;
let prevScrollTop=0, prevPanX=0, prevZoom=1;   // last frame's scroll/pan/zoom, to detect real motion (see tick's lowRes gate)
// Scroll-blit state (see the `oc` offscreen buffer above and tick()/blitScroll()).
// canvasSt = the scrollTop the buffer currently holds (state.scrollTop runs a
// sub-pixel ahead via the lerp). bufferValid/bufferG/bufferKey capture EVERYTHING
// but vertical scroll, so any other change (data, selection, hover, pan, zoom,
// theme, resize, showAllTags, bisect/drag) forces a full re-render before the
// next blit. blitFrames/totalFrames drive the HUD's blit-hit ratio.
let canvasSt=0, bufferValid=false, bufferG=null, bufferKey="";
let blitFrames=0, totalDrawFrames=0;
const edgePaths=new Array(NCOL);
// Per-lane-colour Path2Ds for the branch-colour tags (whole-row wash + left
// bar). Batching every visible row of the same colour into one path lets the
// tag pass cost 2 globalAlpha writes + ≤NCOL fills per frame instead of the old
// 2 fillRects + 3 state changes PER ROW (which janked scroll/pan on tall windows).
const washPaths=new Array(NCOL), barPaths=new Array(NCOL);
// User-dragged column widths (px); null = auto. `branch` is the left label
// column's width; `graph` is the graph column's width (from the branch divider
// to the message divider). Persisted so a resized layout survives reloads — see
// the divider-drag handler in the pointer listeners. `lastTx` caches the last
// drawn graph|message boundary so that handler knows where the divider is.
const COL_LS="gitcat.colw";
function loadColW(){ try{ const o=JSON.parse(localStorage.getItem(COL_LS)||"{}"); return {branch:typeof o.branch==="number"?o.branch:null, graph:typeof o.graph==="number"?o.graph:null}; }catch{ return {branch:null,graph:null}; } }
const colW=loadColW();
function saveColW(){ try{ localStorage.setItem(COL_LS,JSON.stringify(colW)); }catch{} }
let lastTx=0;
const laneX=(l)=>layout.branchColW+PADX+l*layout.laneW-state.panX;
const clampScroll=(v)=>v<0?0:(v>state.maxScroll?state.maxScroll:v);
const clampPan=(v)=>v<0?0:(v>state.maxPanX?state.maxPanX:v);

function recomputeLayout(){
  const z=layout.zoom;
  layout.rowH=Math.max(11,Math.round(ROW_H_BASE*z));
  layout.laneW=LANE_W_BASE*(0.85+0.15*z);
  layout.dotR=DOT_R_BASE*(0.85+0.15*z);
  layout.chipFont="600 "+Math.round(11.5*Math.min(1.3,z))+"px "+FONT_UI;
  // Left branch/tag column width (column layout only): ~14% of the graph,
  // clamped to [MIN,MAX], but never so wide that the graph lanes + subject
  // lose their room — collapses to 0 (falls back to the same rendering path
  // inline layout always uses) when the window is too narrow.
  const autoB=Math.round(Math.min(BRANCH_COL_MAX,Math.max(BRANCH_COL_MIN,view.cssW*0.14)));
  // Gate on the layout MODE, not on the resulting width: column mode's clamp
  // must run unconditionally, exactly as it did pre-inline, since a divider
  // drag can leave colW.branch negative (the drag handler applies no floor of
  // its own) — clamping only when bcw>0 would let that negative value skip
  // straight through to layout.branchColW/laneX() uncorrected.
  let bcw;
  if(graphLabelInline) bcw=0;
  else{
    bcw=colW.branch!=null?Math.round(colW.branch):autoB;
    bcw=Math.max(BRANCH_COL_MIN,Math.min(bcw,Math.round(view.cssW*0.45)));
    if(bcw>view.cssW-AUTHOR_GUTTER-MIN_SUBJECT_W-MIN_GRAPH_W) bcw=0;
  }
  layout.branchColW=(G&&G.N&&view.cssW>0)?bcw:0;
  layout.contentH=(G?G.N:0)*layout.rowH;
  // +bandH(): the pinned header steals bandH() px of on-screen vertical
  // space from every real row (see bandH()'s own comment + the doc block
  // right above drawWorkdirBand()) but reserves NO extra scroll room for
  // itself — without this term the LAST row's y-position at
  // scrollTop===maxScroll works out to exactly view.cssH (fully off-canvas,
  // unreachable/unclickable) whenever bandH()>0, i.e. on every repo with a
  // workdir panel (any open repo, or browser design-mode) that has more
  // commits than fit on screen. bandH() itself is hoisted (function
  // declaration below), so calling it here before its own definition is
  // safe — same reasoning as every other early call site.
  state.maxScroll=Math.max(0,layout.contentH+bandH()-view.cssH);
  state.scrollTarget=clampScroll(state.scrollTarget); state.scrollTop=clampScroll(state.scrollTop);
  // How far right panning is allowed to go: enough that the single WIDEST
  // lane seen anywhere in the whole loaded graph so far (G.laneCount — a
  // running high-water mark, not just what's in the current scroll window)
  // can be panned into view with the same left margin every other lane
  // starts with, and exactly 0 (no panning at all, laneX(l)===PADX+l*laneW
  // same as before this feature existed) whenever the graph is narrow enough
  // to fit already — the overwhelmingly common case.
  const widestLaneX=Math.max(0,((G?G.laneCount:0)-1))*layout.laneW;
  state.maxPanX=Math.max(0,widestLaneX-(view.cssW-layout.branchColW-PADX*2));
  state.panTarget=clampPan(state.panTarget); state.panX=clampPan(state.panX);
  dirty=true;
}
// Keep the offscreen content buffer the same device size as the visible canvas
// (present() blits oc→cv 1:1, so a size mismatch would mis-scale), and invalidate
// the scroll-blit buffer — resizing clears the canvas, so the next frame must be
// a full re-render. Called wherever cv.width/height changes (resize/setRenderDpr).
function syncOffscreen(){ if(oc.width!==cv.width||oc.height!==cv.height){ oc.width=cv.width; oc.height=cv.height; } bufferValid=false; }
function resize(){
  const r=wrap.getBoundingClientRect(); view.cssW=r.width; view.cssH=r.height; view.dpr=window.devicePixelRatio||1;
  view.renderDpr=view.dpr;
  cv.width=Math.round(view.cssW*view.renderDpr); cv.height=Math.round(view.cssH*view.renderDpr);
  ctx.setTransform(view.renderDpr,0,0,view.renderDpr,0,0); syncOffscreen(); recomputeLayout(); positionTicks();
}
// Software-raster fast path (see tick()): while actively scrolling/panning, drop
// the canvas backing store to a fraction of its full pixel count so a webview
// that rasterises the canvas in SOFTWARE (no GPU — as the dev webview does, where
// draw() runs ~35x slower than a GPU browser) pushes far fewer pixels per frame.
// The CSS box is unchanged, so the browser just upscales the smaller buffer and
// the motion hides the blur; it snaps back to full DPR the instant scrolling
// settles. Changing cv.width clears + resets the context, so this only runs on
// the LOW<->FULL transition (never per frame) and draw() re-establishes the
// transform + all its own state. Geometry is all in CSS px (the transform scale
// is the only thing that changes), so layout and hit-testing are untouched.
const INTERACT_RES=0.5, MOTION_CLEAR_ALPHA=0.5;
function setRenderDpr(d){ if(Math.abs(d-view.renderDpr)<0.01) return;
  view.renderDpr=d;
  cv.width=Math.round(view.cssW*d); cv.height=Math.round(view.cssH*d);
  syncOffscreen();
  dirty=true; pendingClear=true; }   // first frame post-resize clears opaque (resized canvas is transparent)

/* ============================================================
   4) DRAW — virtualised pass. Offscreen rows are never touched.
   ============================================================ */
// Is there a lane-`lane` segment in gap `g` (between rows g and g+1) ending at
// its `end` ("top" = leaves row g, "bot" = enters row g+1)? Lets a fold row
// dash only the halves of its lane that really carry a line (a run ending at
// a root has nothing below it).
function laneEdgeAt(g,lane,end){
  if(g<0||g>=G.N-1) return false;
  const a=end==="top"?G.gapTop:G.gapBot;
  for(let k=G.gapStart[g];k<G.gapStart[g+1];k++) if(a[k]===lane) return true;
  return false;
}
// A fold row's mark, in place of the commit dot: a small rounded pill on the
// lane with "⋯" in it, outlined in the lane colour. `ring` = the selection /
// hover outline colour, or null.
function drawFoldPill(x,y,dotR,col,ring){
  const h=dotR*2+2, w=h+dotR*1.6, r=h/2;
  const pill=(pad)=>{ ctx.beginPath(); if(ctx.roundRect) ctx.roundRect(x-w/2-pad,y-h/2-pad,w+2*pad,h+2*pad,r+pad); else ctx.rect(x-w/2-pad,y-h/2-pad,w+2*pad,h+2*pad); };
  pill(0); ctx.fillStyle=theme.bg; ctx.fill(); ctx.lineWidth=1.5; ctx.strokeStyle=col; ctx.stroke();
  if(ring){ pill(2.6); ctx.strokeStyle=ring; ctx.lineWidth=ring===theme.text?1.6:1; ctx.stroke(); }
  ctx.fillStyle=col; ctx.textAlign="center"; ctx.font=Math.round(h*0.9)+"px "+FONT_UI;
  ctx.fillText("⋯",x,y); ctx.textAlign="left";
}
// The {n, from, to} a fold row's label and hover tip interpolate.
function foldParams(f){ return {n:f.count.toLocaleString(), ...foldRange(f, locale())}; }
// Render the SCROLLABLE graph content into the offscreen buffer `oc`. NOT the
// pinned header or the scrollbars — those are per-frame overlays (present()).
// `ctx` is swapped to octx for the duration (restored in finally) so all the
// existing per-row drawing + drawChip paint offscreen with no other changes.
// Only rows [rowLo,rowHi] are drawn — that (not the clip) is what bounds cost on
// the software-rasterised canvas. `strip` (a scroll-blit re-render of just the
// exposed band; caller has set an octx clip): opaque-clear + pin tx to lastTx.
// FULL (strip=false): honour the lowRes motion-blur clear and recompute tx.
function renderContent(st, rowLo, rowHi, strip){
  const {rowH,dotR}=layout, W=view.cssW, H=view.cssH, N=G.N, bh=bandH(), bcw=layout.branchColW;
  ctx=octx;
  try{
  ctx.setTransform(view.renderDpr,0,0,view.renderDpr,0,0);
  // Motion-blur trail while scrolling low-res (pan/zoom only now): clear with a
  // SEMI-transparent bg so each frame leaves a fading ghost, reading as
  // directional motion blur that masks the low-res upscaling. An opaque clear
  // resumes at full res. A strip re-render always clears opaque (within the
  // caller's clip) so it exactly replaces the exposed band.
  if(strip){ ctx.fillStyle=theme.bg; ctx.fillRect(0,0,W,H); }
  else if(lowRes&&!pendingClear){ ctx.globalAlpha=MOTION_CLEAR_ALPHA; ctx.fillStyle=theme.bg; ctx.fillRect(0,0,W,H); ctx.globalAlpha=1; }
  else { ctx.fillStyle=theme.bg; ctx.fillRect(0,0,W,H); }
  pendingClear=false;
  if(N===0){ return; }
  const first=rowLo, last=rowHi;

  const B=bisectDrawerCtrl.active();
  // Active cherry-pick/merge drag: legalPick/legalMerge already run per-hover
  // (pointermove, for the ghost tooltip's own reason text) — reused here
  // per-VISIBLE-ROW so every illegal drop target dims the same way the
  // bisect range already dims out-of-range rows below, leaving legal targets
  // (any non-ancestor row other than the source itself) the only ones at
  // full brightness while a drag is in flight.
  const DR=state.drag;

  // Widest lane touched anywhere in this window — computed UP FRONT (before the
  // channel/edges/rows below) because the recessed graph channel and its
  // divider need to know where the lanes end and the subject/message column
  // begins. Tracks the gap segments too, not just rows with a visible commit
  // dot: a branch whose tip is scrolled off the top still keeps its line
  // running straight through every intervening gap (see layout.rs), so without
  // this a window with no branch-tip row of its own collapsed `tx` to lane 0,
  // squashing every row's subject/sha text against the graph.
  const gStart=Math.max(0,first-1), gEnd=Math.min(N-2,last);
  let maxLane=0;
  // A strip re-render pins tx to lastTx (see below) so it never rescans, keeping
  // the exposed strip's column geometry byte-identical to the blitted content.
  if(!strip){
  for(let g=gStart;g<=gEnd;g++){ const s=G.gapStart[g], e=G.gapStart[g+1];
    for(let k=s;k<e;k++){ if(G.gapTop[k]>maxLane) maxLane=G.gapTop[k]; if(G.gapBot[k]>maxLane) maxLane=G.gapBot[k]; } }
  for(let r=first;r<=last;r++) if(G.commitLane[r]>maxLane) maxLane=G.commitLane[r];
  }
  // ADVERSARIALLY-FOUND FIX: an extremely wide stretch of history (many
  // simultaneously open branch lanes — hundreds is plausible for a large
  // real project's full history) used to push tx arbitrarily far right with
  // nothing bounding it, so the subject text's own starting x could land
  // PAST where the right-anchored author/sha fields begin — not just
  // scrolled off-canvas (which panning above now fixes) but genuinely
  // overlapping/garbling that fixed-position text every frame, for every row
  // in view, any time the window happened to touch that wide a stretch.
  // Clamping tx here keeps the subject column at least MIN_SUBJECT_W wide
  // (worse to read at extreme widths, never overlapping) regardless of how
  // far a lane actually extends — panning is how you reach/inspect lanes
  // that wide, not by widening this column past the point of collision.
  // Graph|message boundary. Auto = just past the widest visible lane (clamped so
  // the subject keeps MIN_SUBJECT_W). A user-dragged graph width can only widen
  // it past the content, never below (max with contentTx) — so lanes never bleed
  // into the message and there's no need to clip; panning still reaches lanes
  // wider than the column. lastTx is cached for the divider-drag hit test.
  const contentTx=Math.min(laneX(maxLane)+dotR+14,W-AUTHOR_GUTTER-MIN_SUBJECT_W);
  const tx=strip?lastTx:(colW.graph!=null
    ? Math.min(Math.max(contentTx,bcw+Math.round(colW.graph)),W-AUTHOR_GUTTER-MIN_SUBJECT_W)
    : contentTx);
  if(!strip) lastTx=tx;

  // Recessed graph channel: the lanes sit in their own slightly darker trough,
  // the GRAPH area only [bcw,tx). The branch column to its left [0,bcw) is a label
  // gutter, NOT part of the darkened lane channel; the message column is to the
  // right of tx. A hairline divider fences off both the branch column (at bcw) and
  // the message column (at tx) so the three zones read as distinct columns like
  // the reference. Drawn before edges/rows so it stays BEHIND the lines and dots.
  ctx.fillStyle="#000"; ctx.globalAlpha=GRAPH_CHANNEL_ALPHA; ctx.fillRect(bcw,0,Math.max(0,tx-bcw),H); ctx.globalAlpha=1;
  ctx.fillStyle=theme.border; ctx.globalAlpha=GRAPH_DIVIDER_ALPHA;
  ctx.fillRect(Math.round(tx)-0.5,0,1,H);
  if(bcw>0) ctx.fillRect(Math.round(bcw)-0.5,0,1,H);
  ctx.globalAlpha=1;

  // bisect band (behind everything) — real rows are offset by +bh (see bandH())
  if(B){ for(let r=first;r<=last;r++){ const y=r*rowH-st+bh;
    if(r>B.lo&&r<B.hi&&!bisectDrawerCtrl.skips.has(r)){ ctx.fillStyle=theme.warning; ctx.globalAlpha=0.12; ctx.fillRect(0,y,W,rowH); ctx.globalAlpha=1; } } }

  // edges — one Path2D per lane colour
  for(let c=0;c<NCOL;c++) edgePaths[c]=null;
  for(let g=gStart;g<=gEnd;g++){
    const yTop=g*rowH+rowH*0.5-st+bh, yBot=(g+1)*rowH+rowH*0.5-st+bh, yMid=(yTop+yBot)*0.5;
    const s=G.gapStart[g], e=G.gapStart[g+1];
    for(let k=s;k<e;k++){const top=G.gapTop[k],bot=G.gapBot[k],col=G.gapColor[k];
      let p=edgePaths[col]; if(!p) p=edgePaths[col]=new Path2D();
      const xTop=laneX(top),xBot=laneX(bot);
      if(top===bot){p.moveTo(xTop,yTop);p.lineTo(xBot,yBot);}
      else{p.moveTo(xTop,yTop);p.bezierCurveTo(xTop,yMid,xBot,yMid,xBot,yBot);}}
  }
  ctx.lineWidth=Math.max(1.7,1.9*layout.zoom); ctx.lineJoin="round"; ctx.lineCap="round";
  for(let c=0;c<NCOL;c++){const p=edgePaths[c];if(p){ctx.strokeStyle=LANE_COLORS[c];ctx.stroke(p);}}
  // Fold rows (focus mode) stand for a RUN of commits, so their lane runs
  // dashed through the row. The solid edges above were stroked into and out of
  // the row's centre; paint the channel back over the lane inside the row
  // (bg + the channel's own wash, + the bisect band's, i.e. exactly what was
  // under it), then dash it — only the halves that really have a line.
  for(let r=first;r<=last;r++){ const f=foldAt(r); if(!f) continue;
    const lane=G.commitLane[r], x=laneX(lane), top=r*rowH-st+bh, ew=ctx.lineWidth+2;
    ctx.fillStyle=theme.bg; ctx.fillRect(x-ew/2,top,ew,rowH);
    ctx.fillStyle="#000"; ctx.globalAlpha=GRAPH_CHANNEL_ALPHA; ctx.fillRect(x-ew/2,top,ew,rowH);
    if(B&&r>B.lo&&r<B.hi&&!bisectDrawerCtrl.skips.has(r)){ ctx.fillStyle=theme.warning; ctx.globalAlpha=0.12; ctx.fillRect(x-ew/2,top,ew,rowH); }
    ctx.globalAlpha=1;
    const up=laneEdgeAt(r-1,lane,"bot"), dn=laneEdgeAt(r,lane,"top");
    if(!up&&!dn) continue;
    ctx.setLineDash([3,3]); ctx.strokeStyle=LANE_COLORS[G.commitColor[r]];
    ctx.beginPath(); ctx.moveTo(x,up?top:top+rowH*0.5); ctx.lineTo(x,dn?top+rowH:top+rowH*0.5); ctx.stroke();
    ctx.setLineDash([]);
  }

  // Branch-colour tags — a colour band that starts at THIS row's node (its commit
  // dot) and runs RIGHTWARD to the message edge (tx), NOT the full graph width;
  // so the band's LEFT edge is ragged, tracking each row's lane with the dot at
  // the band's start, and it leads the eye from the commit toward its message
  // (see the reference). There's no left bar — the band's own left edge at the
  // node is indicator enough. Plus a single solid bar in the lane colour just
  // INSIDE the message column, gapped from both the graph and the message text so
  // it reads as the branch cue beside the message. The label column [0,bcw) and
  // the message text stay on a neutral background. Each band is inset vertically
  // by `gap` px so adjacent rows read as separate tags; the gap shrinks as rows
  // get short (zoomed out). Batched into one Path2D per colour (widths differ per
  // row, fillStyle set once per colour) and filled BEFORE the row loop, so per-row
  // selection/hover overlays + markers draw on top.
  const gap = rowH>=20 ? BRANCH_ROW_GAP : rowH>=13 ? 2 : rowH>=11 ? 1 : 0, bandH2 = Math.max(1, rowH-2*gap);
  const rbarX=tx+RBAR_INSET, rbar=bcw>0;
  for(let c=0;c<NCOL;c++){ washPaths[c]=null; barPaths[c]=null; }
  for(let r=first;r<=last;r++){ const c=G.commitColor[r], ry=r*rowH-st+bh+gap;
    const bx=Math.max(bcw,laneX(G.commitLane[r])-dotR-2), ww=Math.max(0,tx-bx);   // node → message edge
    (washPaths[c]||(washPaths[c]=new Path2D())).rect(bx,ry,ww,bandH2);
    if(rbar){ (barPaths[c]||(barPaths[c]=new Path2D())).rect(rbarX,ry,BRANCH_BAR_W,bandH2); } }
  ctx.globalAlpha=BRANCH_WASH_ALPHA;
  for(let c=0;c<NCOL;c++){ const p=washPaths[c]; if(p){ctx.fillStyle=LANE_COLORS[c];ctx.fill(p);} }
  ctx.globalAlpha=BRANCH_BAR_ALPHA;
  for(let c=0;c<NCOL;c++){ const p=barPaths[c]; if(p){ctx.fillStyle=LANE_COLORS[c];ctx.fill(p);} }
  ctx.globalAlpha=1;

  // The HEAD row (current-branch tip = where you are) among the visible rows, so
  // it can be marked distinctly and kept UNDIMMED — the "you are here" cue. Only
  // the visible window is scanned; an off-screen HEAD simply isn't marked.
  let headRow=-1;
  for(let r=first;r<=last;r++){
    const l=(G.allRefs&&G.allRefs[r])||(G.refs&&G.refs[r]?[G.refs[r]]:[]);
    if(l.some&&l.some(x=>x&&x.kind==="head")){ headRow=r; break; }
  }
  // Frame-constant text metrics, hoisted out of the per-row loop below (#87).
  //
  // All three font strings depend only on layout.zoom, so the loop was rebuilding
  // the same three strings — a Math.round and two concatenations each — once per
  // visible row, and handing each to the ctx.font SETTER, which re-parses it.
  //
  // shaW was a measureText PER ROW for a string whose width cannot vary: a sha is
  // exactly 7 characters (commands.rs:393 truncates it; design mode's hhex pads
  // to 7), and FONT_MONO is a monospace stack (the CSS --mono custom property,
  // falling back to ui-monospace,monospace), so every row's sha has the same
  // advance width. One measurement covers the frame.
  const zc=Math.min(1.25,layout.zoom), zm=Math.min(1.2,layout.zoom);
  const FONT_MSG=Math.round(12.5*zc)+"px "+FONT_UI;
  const FONT_SHA=Math.round(10.5*zm)+"px "+FONT_MONO;
  const FONT_AUTHOR=Math.round(11*zm)+"px "+FONT_UI;
  ctx.font=FONT_SHA;
  const shaW=ctx.measureText("0000000").width;
  ctx.textBaseline="middle"; ctx.font=layout.chipFont;
  // Inline ref-chip bounds are frame-constant (lastTx + window width), so compute
  // once here and reuse across rows instead of allocating per row in the loop;
  // chipEntryAt recomputes the same on pointer events (#30). Unused in column mode.
  const chipBounds=inlineChipBounds();
  for(let r=first;r<=last;r++){
    const y=r*rowH+rowH*0.5-st+bh, x=laneX(G.commitLane[r]), col=LANE_COLORS[G.commitColor[r]];
    const bisectDim = B && !(r>B.lo&&r<B.hi) && r!==B.good && r!==B.bad;
    const dragDim = DR && !(DR.op==="merge"?legalMerge(DR.source,r):legalPick(DR.source,r)).ok;
    const dim = bisectDim || dragDim;
    if(r===state.selectedRow){ ctx.fillStyle=theme.accent; ctx.globalAlpha=state.selectAlpha; ctx.fillRect(0,r*rowH-st+bh,W,rowH); ctx.globalAlpha=1;
      ctx.fillStyle=theme.accent; ctx.fillRect(0,r*rowH-st+bh,3,rowH); }
    else if(r===state.hoverRow){ ctx.fillStyle=theme.text; ctx.globalAlpha=state.hoverAlpha; ctx.fillRect(0,r*rowH-st+bh,W,rowH); ctx.globalAlpha=1; }
    if(B&&r===B.good){ctx.fillStyle=theme.success;ctx.fillRect(0,r*rowH-st+bh,3,rowH);}
    if(B&&r===B.bad){ctx.fillStyle=theme.danger;ctx.fillRect(0,r*rowH-st+bh,3,rowH);}
    if(bisectDrawerCtrl.cur!=null&&r===bisectDrawerCtrl.cur){ctx.fillStyle=theme.accent;ctx.fillRect(0,r*rowH-st+bh,3,rowH);}
    // HEAD (current position) — a bright accent bar down the row's left edge, the
    // row-level half of the "you are here" cue (the dot ring below is the other).
    if(r===headRow){ ctx.fillStyle=theme.accent; ctx.fillRect(0,r*rowH-st+bh,4,rowH); }
    ctx.globalAlpha=dim?0.4:1;
    const fold=foldAt(r);
    if(fold){ drawFoldPill(x,y,dotR,col,r===state.selectedRow?theme.text:r===state.hoverRow?theme.muted:null); }
    else{
    ctx.beginPath(); ctx.arc(x,y,dotR,0,TAU);
    if(G.isMerge[r]){ctx.fillStyle=theme.bg;ctx.fill();ctx.lineWidth=2;ctx.strokeStyle=col;ctx.stroke();}
    else{ctx.fillStyle=col;ctx.fill();}
    if(r===state.selectedRow){ctx.beginPath();ctx.arc(x,y,dotR+3.2,0,TAU);ctx.strokeStyle=theme.text;ctx.lineWidth=1.6;ctx.stroke();}
    else if(r===state.hoverRow){ctx.beginPath();ctx.arc(x,y,dotR+2.6,0,TAU);ctx.strokeStyle=theme.muted;ctx.lineWidth=1;ctx.stroke();}
    }
    if(bisectDrawerCtrl.cur!=null&&r===bisectDrawerCtrl.cur&&r!==state.selectedRow){ctx.beginPath();ctx.arc(x,y,dotR+3.4,0,TAU);ctx.strokeStyle=theme.accent;ctx.lineWidth=2;ctx.stroke();}
    // HEAD (current position) — a bold accent ring + soft glow around its dot, so
    // "where am I" pops even in a busy graph. Drawn last so it sits over the other
    // rings; kept undimmed by the ancestor overlay (which skips headRow).
    if(r===headRow){ ctx.save(); ctx.shadowColor=theme.accent; ctx.shadowBlur=7; ctx.beginPath(); ctx.arc(x,y,dotR+4.5,0,TAU); ctx.strokeStyle=theme.accent; ctx.lineWidth=2.6; ctx.stroke(); ctx.restore(); }
    // Inline chips start MSG_TEXT_PAD past tx unconditionally — same inset
    // column mode's message text gets after ITS divider (bcw). Also, not
    // incidentally, clears dividerAt's COL_HANDLE (5px) grab zone around
    // lastTx (11>5): chips used to start flush AT tx, so the first chip's own
    // left edge sat inside the graph|message divider's hit zone — a click
    // meant to select/open that chip could instead start a colDrag (and any
    // hand-tremor pixel of movement would persist a `colW.graph` override on
    // release). Every inline row's text column starts here now, labelled or
    // not — there's no more "stays exactly at tx" case.
    let cx=tx+MSG_TEXT_PAD; ctx.font=layout.chipFont;
    // Ref labels — drawGutterChips lays them out in display order (priority +
    // per-commit rotation), tinted to THIS row's lane colour in BOTH layouts so
    // the label matches the lane lines beside it, and adds a "+N" pill when
    // they don't all fit. In column mode (bcw>0) they live in the left
    // BRANCH/TAG gutter and the subject stays put at cx; inline (bcw===0) they
    // sit before the subject, advancing cx past whatever was drawn.
    if(bcw>0){ drawGutterChips(r,BRANCH_PAD_L,bcw-6,y,col,6); }
    else {
      // Same breathing room after the last chip that column mode's message
      // gets after ITS divider (MSG_TEXT_PAD, applied above to cx already) —
      // drawGutterChips returns the right edge of the last thing it actually
      // drew (a chip, or the "+N" pill), so without this the subject starts
      // flush against that border. Only when something was drawn: an
      // unlabelled row's subject stays exactly at cx (tx+MSG_TEXT_PAD).
      //
      // That trailing pad is subtracted from the chips' own x-limit rather
      // than added past it, so a row whose chips fill the limit still leaves
      // the subject its full MIN_SUBJECT_W. Capping at
      // W-AUTHOR_GUTTER-MIN_SUBJECT_W and THEN adding the pad pushed the
      // subject MSG_TEXT_PAD px into that floor (40 -> 29).
      //
      // Chips are the only term this controls. cx's own tx+MSG_TEXT_PAD above
      // eats the same 11px whenever tx has been dragged out to ITS
      // W-AUTHOR_GUTTER-MIN_SUBJECT_W clamp — on labelled and unlabelled rows
      // alike, and long before this limit is in play. That one predates the
      // chips and is left alone here.
      const cx0=cx;
      cx=drawGutterChips(r,cx,chipBounds.xLimit,y,col,chipBounds.gap);
      if(cx>cx0) cx+=MSG_TEXT_PAD;
    }
    if(fold&&rowH>=15){
      // No subject, sha or author of its own — one muted line: how many, when.
      ctx.font=FONT_MSG; ctx.fillStyle=theme.muted; ctx.textAlign="left";
      let s=t("graph.fold_label",foldParams(fold)); const maxw=W-cx-AUTHOR_GUTTER;
      if(ctx.measureText(s).width>maxw) s=fitEllipsis(s,maxw,4,measureCtx)+"…";
      ctx.fillText(s,cx,y);
    }
    else if(rowH>=15){
      // Reserve room for BOTH the author preview and the sha (AUTHOR_GUTTER
      // below) — previously only the sha itself (96px) was reserved, so
      // adding the author name here without widening this would have let a
      // long commit message visually collide with it.
      ctx.font=FONT_MSG; ctx.fillStyle=theme.text; ctx.textAlign="left";
      let s=msgOf(r); if(s.length>LABEL_MAX) s=s.slice(0,LABEL_MAX); const maxw=W-cx-AUTHOR_GUTTER;
      if(ctx.measureText(s).width>maxw) s=fitEllipsis(s,maxw,4,measureCtx)+"…"; // #88: bisect, not strip-one-and-remeasure
      ctx.fillText(s,cx,y);
      // Sha FIRST, then the author. The other order needed a third font
      // assignment to put the mono face back after the author's UI face
      // clobbered it — the old comment there said as much. Drawing in font
      // order costs two assignments instead of three and reads the same on
      // screen: both are theme.muted, both right-aligned, neither overlaps.
      ctx.fillStyle=theme.muted; ctx.textAlign="right"; ctx.font=FONT_SHA;
      ctx.fillText(hhex(r),W-14,y);
      // Author preview — right next to the sha, so who wrote a commit is
      // visible at a glance without opening its detail panel. Own (slightly
      // larger, UI-font-not-mono) style so it doesn't read as part of the
      // hash itself; truncated the same way the message above is. Positioned
      // off the hoisted shaW.
      ctx.font=FONT_AUTHOR;
      let a=authorOf(r); if(a.length>LABEL_MAX) a=a.slice(0,LABEL_MAX); const maxAuthorW=AUTHOR_GUTTER-96-8;
      if(ctx.measureText(a).width>maxAuthorW) a=fitEllipsis(a,maxAuthorW,1,measureCtx)+"…"; // #88
      ctx.fillText(a,W-14-shaW-8,y);
      ctx.textAlign="left";
    }
    ctx.globalAlpha=1;
  }
  // Dim commits already IN the current branch (ancestors of HEAD, flagged by the
  // backend graph walk) with one batched bg-colour wash over those rows, so
  // un-merged work stands out. Skip the selected/hovered row (keep it crisp) and
  // skip entirely during bisect/drag, which own their own dimming. Absent flag
  // (demo mode / non-streaming) => nothing dimmed.
  const BH=(!B&&!DR)?branchHiNow():null;
  if(BH){
    const gg = rowH>=20 ? BRANCH_ROW_GAP : rowH>=13 ? 2 : rowH>=11 ? 1 : 0, bh2=Math.max(1,rowH-2*gg);
    let hp=null;
    for(let r=first;r<=last;r++){
      if(BH.has(r)) continue;
      (hp||(hp=new Path2D())).rect(0, r*rowH-st+bh+gg, W, bh2);
    }
    if(hp){ ctx.fillStyle=theme.bg; ctx.globalAlpha=BRANCH_HI_DIM_ALPHA; ctx.fill(hp); ctx.globalAlpha=1; }
  }
  else if(!B && !DR && BACKEND && BACKEND.rows){
    const gg = rowH>=20 ? BRANCH_ROW_GAP : rowH>=13 ? 2 : rowH>=11 ? 1 : 0, bh2=Math.max(1,rowH-2*gg);
    let ap=null;
    for(let r=first;r<=last;r++){
      if(r===state.selectedRow||r===state.hoverRow||r===headRow) continue; // keep HEAD (current position) crisp
      const rr=BACKEND.rows[r]; if(!rr||!rr.ancestor) continue;
      (ap||(ap=new Path2D())).rect(0, r*rowH-st+bh+gg, W, bh2);
    }
    if(ap){ ctx.fillStyle=theme.bg; ctx.globalAlpha=ANCESTOR_DIM_ALPHA; ctx.fill(ap); ctx.globalAlpha=1; }
  }
  } finally { ctx=vctx; }   // always restore the visible context, even if a draw throws
}
// Composite the offscreen content buffer onto the visible canvas, then draw the
// per-frame OVERLAYS that are never part of the blittable buffer: the pinned
// header band (fixed at the top, drawn over the scrolled-under content), the
// active drag ghost, and both scrollbars (translucent, thumbs at the live
// scroll/pan position). Runs under identity for the 1:1 blit, then the renderDpr
// transform for the CSS-px overlays.
function present(){
  ctx=vctx;
  ctx.setTransform(1,0,0,1,0,0);
  ctx.drawImage(oc,0,0);
  ctx.setTransform(view.renderDpr,0,0,view.renderDpr,0,0);
  if(workdirAvailable()) drawWorkdirBand();
  if(state.drag) drawDragGhost();
  drawScrollbar(state.scrollTop,view.cssH,view.cssW);
  drawHScrollbar(view.cssH,view.cssW);
}
// The visible window's row range for a given scroll offset.
function computeVisibleRange(st){
  const rowH=layout.rowH, H=view.cssH, N=G.N;
  if(N===0) return [0,-1];
  return [Math.max(0,Math.min(N-1,Math.floor(st/rowH))), Math.max(0,Math.min(N-1,Math.floor((st+H)/rowH)))];
}
// FULL frame: render the whole visible window into the buffer, composite, and
// snapshot the buffer identity so the next frame's tick() can tell whether a
// cheap scroll-blit is safe. The single entry point every non-scroll redraw
// (data change, selection, theme, resize, …) still calls as `draw()`.
//
// No-op while `G` is still null (graph not loaded yet): the FIRST
// requestAnimationFrame(tick) fires on the very next paint after boot —
// `dirty` starts true and `bufferValid` starts false (see their own
// declarations), so tick() always attempts a FULL draw on its very first
// frame, which on a cold launch is reliably AFTER openRepo's async IPC
// round-trip has already set G, purely because JIT/module-compile overhead
// delays that first paint. A warm window (Vite's module cache already hot —
// reliably true for every window opened after the first, see windows.rs's
// own module doc) has no such delay: its first frame can fire before the
// backend has responded, G is still null, and computeVisibleRange's `G.N`
// threw uncaught — which, since `requestAnimationFrame(tick)` is the LAST
// line of tick(), killed the redraw loop FOREVER (not just one skipped
// frame): every later frame never ran, so the canvas stayed permanently
// blank even though the data layer went on to load and render its own DOM
// content fine, and even though a later resize/focus/wait could never
// recover a loop that was simply never rescheduled. Returning here instead
// leaves `bufferValid` false, so every subsequent frame keeps retrying this
// same early-out (tick()'s own `needsFull` check short-circuits on
// `!bufferValid` before it would otherwise reach a `G.N` access of its own)
// until the real graph arrives and `dirty=true` (openRepo's own load path)
// schedules the first REAL draw.
function draw(){
  if(!G) return;
  const t0=performance.now();
  const [first,last]=computeVisibleRange(state.scrollTop);
  renderContent(state.scrollTop, first, last, false);
  canvasSt=state.scrollTop; bufferValid=true; bufferG=G; bufferKey=bufferKeyNow();
  present();
  perf.lastDrawMs=performance.now()-t0;
}
// Everything-but-vertical-scroll, as a comparable key. If any of this differs
// from what the buffer was rendered with, a blit would show stale pixels, so
// tick() forces a FULL. `bufferG` (G's object identity, reassigned on every data
// change) is compared separately in tick().
function bufferKeyNow(){
  return view.renderDpr+"|"+Math.round(state.panX*100)+"|"+layout.zoom+"|"+cv.width+"|"+cv.height+"|"+bandH()+"|"+colW.graph+"|"+colW.branch+"|"+(showAllTags?1:0)+"|"+(graphTagsFirst?1:0)+"|"+graphLabelInline+"|"+refRotEpoch+"|"+themeEpoch+"|"+(bisectDrawerCtrl.active()?1:0)+"|"+bisectDrawerCtrl.cur+"|"+(state.drag?1:0)+"|"+state.selectedRow+"|"+state.hoverRow+"|"+(branchHi?branchHi.from:-1);
}
// True when the row-highlight fades have reached their targets — a blit copies
// baked pixels, so a mid-animation alpha (fading a selection/hover tint in/out)
// must fall to FULL until it settles.
function alphaSettled(){
  const selTarget=state.selectedRow>=0?0.20:0, hovTarget=(state.hoverRow>=0&&state.hoverRow!==state.selectedRow)?0.08:0;
  return Math.abs(selTarget-state.selectAlpha)<=0.003 && Math.abs(hovTarget-state.hoverAlpha)<=0.003;
}
// BLIT frame: the ONLY change since the buffer was rendered is a vertical scroll.
// Copy the buffer shifted by the (integer device-px) delta and re-render just the
// newly-exposed strip — full resolution, text intact. `canvasSt` tracks the exact
// scroll the buffer holds; the sub-device-px residual never accumulates (rounded
// each frame) and the settle FULL draw snaps it exact.
function blitScroll(){
  const t0=performance.now();
  const W=view.cssW, H=view.cssH, dpr=view.renderDpr, Wdev=cv.width, Hdev=cv.height, rowH=layout.rowH, bh=bandH(), N=G.N;
  const dyDev=Math.round((state.scrollTop-canvasSt)*dpr);
  if(dyDev===0){ present(); perf.lastDrawMs=performance.now()-t0; return; }
  if(Math.abs(dyDev)>=Hdev){ draw(); return; }   // jump larger than the viewport → cheaper to full-render
  // Shift the buffer vertically by dyDev device px (identity transform).
  octx.setTransform(1,0,0,1,0,0);
  if(dyDev>0){ octx.drawImage(oc, 0,dyDev,Wdev,Hdev-dyDev, 0,0,Wdev,Hdev-dyDev); }        // scrolled down: content up, expose bottom
  else { const d=-dyDev; octx.drawImage(oc, 0,0,Wdev,Hdev-d, 0,d,Wdev,Hdev-d); }          // scrolled up: content down, expose top
  canvasSt += dyDev/dpr;
  // Exposed band (CSS px), padded on the interior by a margin so bezier edges,
  // selection/HEAD rings and the HEAD glow (shadowBlur) from the adjacent row
  // aren't clipped at the seam.
  const margin=rowH+layout.dotR+8;
  let y0,y1;
  if(dyDev>0){ y1=H; y0=H-dyDev/dpr-margin; } else { y0=bh; y1=bh+(-dyDev)/dpr+margin; }
  const cY0dev=Math.max(0,Math.floor(y0*dpr)), cY1dev=Math.min(Hdev,Math.ceil(y1*dpr));
  // ±1 row so a dot/ring/glow from the row just outside the clip still paints
  // into the seam (renderContent draws edges from rLo-1 already; this covers the
  // dots/markers those rows own too).
  const rLo=Math.max(0,Math.min(N-1,Math.floor((canvasSt+cY0dev/dpr-bh)/rowH))-1);
  const rHi=Math.max(0,Math.min(N-1,Math.floor((canvasSt+cY1dev/dpr-bh)/rowH)+1));
  octx.save();
  octx.setTransform(1,0,0,1,0,0);
  octx.beginPath(); octx.rect(0,cY0dev,Wdev,cY1dev-cY0dev); octx.clip();
  renderContent(canvasSt, rLo, rHi, true);
  octx.restore();
  present();
  perf.lastDrawMs=performance.now()-t0;
}
// The pinned "Uncommitted changes" row — a genuine fixed HEADER (bandH()
// tall, one row) sitting ABOVE the scrollable row viewport, like a sticky
// table header. Real rows are offset by +bandH() (see draw()'s row loop,
// hitTest(), drawDragGhost(), zoomAt()) so row 0 gets its own real slot
// right below the header instead of sharing screen space with it —
// previously the band was painted OVER whatever real row happened to be
// scrolled to the very top, permanently hiding row 0 and eating its clicks
// (hitTest checked the band before ever falling through to real-row math).
// contentH is deliberately UNCHANGED (row-count only; the header is chrome,
// not scrollable content) — only the row<->y mapping shifts, and
// recomputeLayout()'s maxScroll has bandH() folded into it (see there) so
// the LAST row still gets a full slot at max scroll. This comment used to
// call the un-adjusted case "a much smaller, rarer cosmetic" overhang past
// the canvas edge — that undersold it: at scrollTop===maxScroll the last
// row's y-position worked out to EXACTLY view.cssH, i.e. it rendered and
// hit-tested entirely off-canvas — 100% unreachable/unclickable (the root
// commit, permanently) on any repo with more commits than fit on screen,
// not a cosmetic sliver. Fixed by adding bandH() to maxScroll's own formula.
// Uses theme.accent2 for its dot — deliberately NOT one of the
// --l0../LANE_COLORS lane colours, so it never reads as "a real commit".
function drawWorkdirBand(){
  const rowH=layout.rowH, W=view.cssW, dotR=layout.dotR;
  const active=state.selectedRow===-2, hover=state.hoverRow===-2;
  ctx.fillStyle=theme.panel; ctx.fillRect(0,0,W,rowH);
  if(active){ ctx.fillStyle=theme.accent; ctx.globalAlpha=0.20; ctx.fillRect(0,0,W,rowH); ctx.globalAlpha=1;
    ctx.fillStyle=theme.accent; ctx.fillRect(0,0,3,rowH); }
  else if(hover){ ctx.fillStyle=theme.text; ctx.globalAlpha=0.08; ctx.fillRect(0,0,W,rowH); ctx.globalAlpha=1; }
  const y=rowH*0.5, x=laneX(0);
  ctx.beginPath(); ctx.arc(x,y,dotR,0,TAU); ctx.fillStyle=theme.accent2; ctx.fill();
  if(active){ ctx.beginPath(); ctx.arc(x,y,dotR+3.2,0,TAU); ctx.strokeStyle=theme.text; ctx.lineWidth=1.6; ctx.stroke(); }
  else if(hover){ ctx.beginPath(); ctx.arc(x,y,dotR+2.6,0,TAU); ctx.strokeStyle=theme.muted; ctx.lineWidth=1; ctx.stroke(); }
  ctx.textBaseline="middle"; ctx.textAlign="left";
  ctx.font=Math.round(12.5*Math.min(1.25,layout.zoom))+"px "+FONT_UI; ctx.fillStyle=theme.text;
  ctx.fillText(t("workdir.uncommitted_changes"),x+dotR+14,y);
  const s=workdirCtrl.status;
  const nConflict=s?s.conflicted:0, nStaged=s?s.staged.length:0, nUnstaged=s?s.unstaged.length:0;
  const badge=nConflict?t("workdir.n_conflicted",{n:nConflict})
    :(nStaged||nUnstaged)?t("workdir.staged_unstaged",{staged:nStaged,unstaged:nUnstaged})
    :t("workdir.clean");
  ctx.font=Math.round(10.5*Math.min(1.2,layout.zoom))+"px "+FONT_MONO;
  ctx.fillStyle=nConflict?theme.danger:theme.muted; ctx.textAlign="right";
  ctx.fillText(badge,W-14,y); ctx.textAlign="left";
  ctx.strokeStyle=theme.border; ctx.lineWidth=1;
  ctx.beginPath(); ctx.moveTo(0,rowH+0.5); ctx.lineTo(W,rowH+0.5); ctx.stroke();
}
// `maxWidth`, when given, caps the WHOLE chip (label + padding + any leading
// icons) — a label that would exceed it is shrunk to fit with a trailing "…",
// same shrink-one-char-at-a-time-and-remeasure approach the subject/author
// text below already use. `maxWidth<=pad*2+iconsW+8` means there's no usable
// room at all (not even a one-char label plus ellipsis would read as anything
// but a sliver) — draws nothing and returns `x` unchanged rather than a
// garbled chip.
const CHIP_PAD=6;
// How much leading width `entry`'s glyphs take inside the chip (0 for a tag).
function chipIconsW(entry, h) {
  const s = chipIconSize(h);
  return (entry.local ? s + CHIP_ICON_GAP : 0) + (entry.remote ? s + CHIP_ICON_GAP : 0);
}
// Measure a chip's drawn width, truncating the label to fit `maxWidth` (px). It
// stays a pure measurement (no drawing) so drawGutterChips can decide fit —
// including reserving room for a "+N" pill — before committing paint. Returns
// null when there isn't room for even a minimal chip.
function measureChip(entry, maxWidth) {
  ctx.font = layout.chipFont;
  const h = Math.round(16.5 * Math.min(1.25, layout.zoom));
  const iconsW = chipIconsW(entry, h);
  if (maxWidth != null && maxWidth <= CHIP_PAD * 2 + iconsW + 8) return null;
  let text = entry.label.length > LABEL_MAX ? entry.label.slice(0, LABEL_MAX) : entry.label;
  if (maxWidth != null) {
    const textMax = maxWidth - CHIP_PAD * 2 - iconsW;
    // #88: the same bisection as the row subject/author above. A ref chip is
    // measured for EVERY visible row's every label, so the linear scan cost
    // here scaled with label length times rows times chips.
    if (ctx.measureText(text).width > textMax) text = fitEllipsis(text, textMax, 1, measureCtx) + "…";
  }
  return { text, w: ctx.measureText(text).width + CHIP_PAD * 2 + iconsW };
}
// Pick black-or-white text for a solid fill colour, via the WCAG relative
// luminance the "black text" vs "white text" contrast ratio is itself built
// on (gamma-corrected sRGB, not a raw-channel luma average) — a naive
// (0.299R+0.587G+0.114B) luma threshold picks the LOSING colour for several of
// our saturated lane hexes (e.g. light theme's teal/orange/blue lanes read as
// "dark" under that formula but actually contrast better with black text), so
// this compares against the real crossover point (~0.179) instead of
// guessing one. `hex` is #rgb or #rrggbb; anything else (a stray CSS
// variable, an empty string before the theme's first read) falls back to
// white rather than throwing.
function fgForFill(hex) {
  let h = String(hex || "").replace("#", "");
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  const r = parseInt(h.slice(0, 2), 16) / 255, g = parseInt(h.slice(2, 4), 16) / 255, b = parseInt(h.slice(4, 6), 16) / 255;
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return "#ffffff";
  const lin = (c) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  const L = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  return L > 0.179 ? "#111417" : "#ffffff";
}
// Paint a pre-measured chip (see measureChip), leading with a monitor/cloud
// glyph per `entry.local`/`entry.remote` (see reforder.ts::mergeRefChips) so a
// folded local+remote pair reads as one chip with both icons, not two chips
// with the same label.
function paintChip(x, y, text, w, entry, rowColor) {
  // Every chip tints to its ROW's lane colour, in both layouts, so the label
  // always matches the lane lines it sits beside — one colour story for the
  // whole row. What KIND of ref it is no longer rides on colour at all: the
  // monitor/cloud glyphs carry local/remote, and head's solid fill (below)
  // carries "you are here". `|| refKindColor(kind)` is defensive-only: both
  // call sites (drawGutterChips, in both layouts) always pass a real lane
  // colour as rowColor.
  const kind = entry.kind;
  const col = rowColor || refKindColor(kind);
  ctx.font = layout.chipFont;
  const h = Math.round(16.5 * Math.min(1.25, layout.zoom));
  ctx.beginPath(); if (ctx.roundRect) ctx.roundRect(x, y - h / 2, w, h, 4); else ctx.rect(x, y - h / 2, w, h);
  ctx.fillStyle = col; ctx.globalAlpha = kind === "head" ? 0.95 : 0.26; ctx.fill(); ctx.globalAlpha = 1;
  ctx.lineWidth = 1; ctx.strokeStyle = col; ctx.stroke();
  // Non-head labels draw their text (and glyphs) in the bright theme.text (NOT
  // the branch colour on a same-colour tint, which read as low-contrast/
  // blurry) — the colour identity stays in the border + fill tint. head sits
  // on a near-opaque (0.95-alpha) fill of `col` itself, so its text/glyphs
  // pick black or white via fgForFill(col) above instead of a fixed
  // theme.bg — a fixed colour reads fine on dark theme's light pastel lanes
  // (theme.bg is dark there) but fails WCAG on several of light theme's
  // darker/saturated lanes (theme.bg is white there, so it was always the
  // "white text" choice, regardless of what the lane actually needed).
  const fg = kind === "head" ? fgForFill(col) : theme.text;
  const s = chipIconSize(h);
  let ix = x + CHIP_PAD;
  if (entry.local) { paintChipIcon(CHIP_ICON_MONITOR, ix, y, s, fg); ix += s + CHIP_ICON_GAP; }
  if (entry.remote) { paintChipIcon(CHIP_ICON_CLOUD, ix, y, s, fg); ix += s + CHIP_ICON_GAP; }
  ctx.fillStyle = fg; ctx.textAlign = "left"; ctx.fillText(text, ix, y + 0.5);
  return x + w;
}
// The muted "+N" overflow pill telling you N more refs are hidden here and that
// clicking cycles them into view. Returns its width so the caller can record a
// click target. Deliberately quieter than a real chip (dashed-feel low-contrast
// fill) so it reads as an affordance, not another label.
function paintPlus(x,y,n){
  ctx.font=layout.chipFont;
  const text="+"+n, w=ctx.measureText(text).width+CHIP_PAD*2, h=Math.round(16.5*Math.min(1.25,layout.zoom));
  ctx.beginPath(); if(ctx.roundRect)ctx.roundRect(x,y-h/2,w,h,4);else ctx.rect(x,y-h/2,w,h);
  ctx.fillStyle=theme.muted; ctx.globalAlpha=0.14; ctx.fill(); ctx.globalAlpha=1;
  ctx.lineWidth=1; ctx.strokeStyle=theme.muted; ctx.globalAlpha=0.55; ctx.stroke(); ctx.globalAlpha=1;
  ctx.fillStyle=theme.muted; ctx.textAlign="left"; ctx.fillText(text,x+CHIP_PAD,y+0.5);
  return w;
}
// Chip glyphs — the SAME lucide icons the sidebar renders as Svelte components
// (@lucide/svelte v1.24.0, ISC: `monitor`, `cloud`), here as raw path data in a
// Path2D because a canvas can't host a component and emoji render differently
// per webview. Stroked in the label's own TEXT colour (paintChip's `fg`), at
// chip scale, so the glyphs read as part of the label, not a separate colour
// story; lucide draws in a 24×24 box with stroke-width 2, so scaling the box
// scales the stroke too.
const CHIP_ICON_CLOUD = new Path2D("M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z");
const CHIP_ICON_MONITOR = new Path2D(
  "M4 3h16a2 2 0 0 1 2 2v10a2 2 0 0 1 -2 2H4a2 2 0 0 1 -2 -2V5a2 2 0 0 1 2 -2Z M8 21h8 M12 17v4",
);
const CHIP_ICON_GAP = 3;
function chipIconSize(h) { return Math.max(8, h - 6); }
// Stroke one glyph with its 24-box scaled to `size` px at (x, yMid-centred).
function paintChipIcon(path, x, yMid, size, col) {
  ctx.save();
  ctx.translate(x, yMid - size / 2);
  ctx.scale(size / 24, size / 24);
  ctx.lineWidth = 2; ctx.lineCap = "round"; ctx.lineJoin = "round";
  ctx.strokeStyle = col; ctx.stroke(path);
  ctx.restore();
}
// Greedily lay out up to `cap` chips from `list` starting at x0, each truncated
// to the room remaining before `xLimit`. Pure layout (measure only) — returns
// the placed chips with their x/width so the caller paints them after deciding
// whether a "+N" pill needs reserving.
function fitChips(list,cap,x0,xLimit,gap){
  const out=[]; let x=x0;
  for(let i=0;i<cap&&i<list.length;i++){
    const m=measureChip(list[i],xLimit-x);
    if(!m) break;
    out.push({entry:list[i], text:m.text, x, w:m.w});
    x+=m.w+gap;
  }
  return out;
}
const PLUS_RESERVE=34;
// The inline-mode gap between chips (and after the last chip before the "+N"
// pill). Named so the draw call site (drawGutterChips in inline mode) and the
// on-demand hit test (inlineChipBounds -> chipEntryAt) can't drift apart.
const CHIP_GAP_INLINE=8;
// Greedy chip fit + the "+N" pill's re-fit, shared by the draw path
// (drawGutterChips) and the on-demand hit test (chipEntryAt) so both lay a row's
// chips out at byte-identical spans. Fit once with no reservation; only if some
// overflow, re-fit leaving room for the pill so it never collides with the last
// chip. Returns the placed chips (x/width) and how many didn't fit.
function fitChipsWithPill(list,cap,x0,xLimit,gap){
  let placed=fitChips(list,cap,x0,xLimit,gap);
  let overflow=list.length-placed.length;
  if(overflow>0){
    placed=fitChips(list,cap,x0,xLimit-PLUS_RESERVE-gap,gap);
    overflow=list.length-placed.length;
  }
  return {placed,overflow};
}
// Row-independent inline chip bounds — where drawGutterChips lays chips out in
// inline mode (bcw===0): starting just past the graph|message divider
// (lastTx+MSG_TEXT_PAD, matching the draw loop's own `cx`, which is
// tx+MSG_TEXT_PAD with tx===lastTx after every full render / pinned to lastTx in
// a strip render — the same invariant dividerAt relies on), limited so the
// subject keeps MIN_SUBJECT_W plus its trailing pad. Shared with chipEntryAt so
// on-demand hit-testing reproduces the exact spans the frame painted, with no
// per-frame recorded map to retain or prune (#30).
function inlineChipBounds(){
  return {x0:lastTx+MSG_TEXT_PAD, xLimit:view.cssW-AUTHOR_GUTTER-MIN_SUBJECT_W-MSG_TEXT_PAD, gap:CHIP_GAP_INLINE};
}
// Draw a row's ref chips into the gutter (or inline before the subject), plus a
// "+N" pill when some don't fit — recording that pill's x-span in overflowHit so
// a click there cycles the row (see endPointer). Returns the x just past the
// last thing drawn (inline mode advances the subject past it). `rowColor` is
// the row's lane colour — every chip tints to it in both layouts (see
// paintChip). Reserved room for the pill (PLUS_RESERVE) is generous enough for a
// two-digit count so it always fits. Which individual chip sits under a given x
// (for the hover tooltip + label menu) is answered on demand by chipEntryAt,
// which replays this same fit — so nothing per-chip is recorded here.
function drawGutterChips(row,x0,xLimit,y,rowColor,gap){
  overflowHit.delete(row);
  const list=displayChipsFor(row);
  if(!list.length) return x0;
  const cap=showAllTags?list.length:1;
  const {placed,overflow}=fitChipsWithPill(list,cap,x0,xLimit,gap);
  let endX=x0;
  for(const c of placed){ paintChip(c.x,y,c.text,c.w,c.entry,rowColor); endX=c.x+c.w; }
  if(overflow>0){
    const px=placed.length?endX+gap:x0;
    ctx.font=layout.chipFont;
    const pw=ctx.measureText("+"+overflow).width+CHIP_PAD*2;
    // Only draw the pill when it actually fits — a user can drag the branch
    // column down to almost nothing, and a pill bleeding into the graph channel
    // would be worse than just omitting it there.
    if(px+pw<=xLimit){ paintPlus(px,y,overflow); overflowHit.set(row,{x0:px, x1:px+pw}); endX=px+pw; }
  }
  return endX;
}
function drawDragGhost(){
  const d=state.drag, rowH=layout.rowH, st=state.scrollTop, bh=bandH();
  const sy=d.source*rowH+rowH*0.5-st+bh, sx=laneX(G.commitLane[d.source]);
  ctx.setLineDash([4,4]); ctx.strokeStyle=d.legal?theme.accent:theme.danger; ctx.lineWidth=1.5;
  ctx.beginPath(); ctx.moveTo(sx,sy); ctx.lineTo(d.x,d.y); ctx.stroke(); ctx.setLineDash([]);
  ctx.beginPath(); ctx.arc(d.x,d.y,layout.dotR+1,0,TAU); ctx.fillStyle=d.legal?theme.accent:theme.danger; ctx.fill();
  if(d.target!=null){const ty=d.target*rowH-st+bh; ctx.strokeStyle=d.legal?theme.accent:theme.danger; ctx.lineWidth=1.4;
    ctx.setLineDash([5,3]); ctx.strokeRect(1,ty,view.cssW-2,rowH); ctx.setLineDash([]);}
}
function scrollbarGeom(H,W){ if(layout.contentH<=H) return null;
  const SB_W=10, thumbH=Math.max(30,H*(H/layout.contentH)), thumbY=state.maxScroll>0?(state.scrollTop/state.maxScroll)*(H-thumbH):0;
  return {x:W-SB_W-2,w:SB_W,thumbY,thumbH,H}; }
function drawScrollbar(st,H,W){ const g=scrollbarGeom(H,W); if(!g)return;
  ctx.fillStyle=theme.muted; ctx.globalAlpha=state.isInteracting?0.5:0.26;
  ctx.beginPath(); if(ctx.roundRect)ctx.roundRect(g.x,g.thumbY+2,g.w,g.thumbH-4,5);else ctx.rect(g.x,g.thumbY+2,g.w,g.thumbH-4);
  ctx.fill(); ctx.globalAlpha=1; }
// Horizontal counterpart to scrollbarGeom/drawScrollbar above — purely a
// visual "you can pan sideways, and here's roughly where you are" cue (see
// state.panX's own doc comment for why panning exists at all); dragging it
// directly isn't wired up since the empty-canvas click-drag gesture
// (pointermove's `down.moved` branch) already pans horizontally exactly like
// it already scrolled vertically, one drag covers both axes at once.
function hScrollbarGeom(H,W){ if(state.maxPanX<=0) return null;
  const totalW=W+state.maxPanX, SB_H=10, thumbW=Math.max(30,W*(W/totalW)), thumbX=(state.panX/state.maxPanX)*(W-thumbW);
  return {y:H-SB_H-2,h:SB_H,thumbX,thumbW,W}; }
function drawHScrollbar(H,W){ const g=hScrollbarGeom(H,W); if(!g)return;
  ctx.fillStyle=theme.muted; ctx.globalAlpha=state.isInteracting?0.5:0.26;
  ctx.beginPath(); if(ctx.roundRect)ctx.roundRect(g.thumbX+2,g.y,g.thumbW-4,g.h,5);else ctx.rect(g.thumbX+2,g.y,g.thumbW-4,g.h);
  ctx.fill(); ctx.globalAlpha=1; }

/* ============================================================
   5) HIT TEST — pure arithmetic, works at any commit count
   ============================================================ */
// True when the pinned "Uncommitted changes" band should be drawn/hittable:
// a real repo is open (Tauri), or we're in browser design mode (where a repo
// is never "open" but the synthetic graph stands in for one throughout).
function workdirAvailable(){ return IN_TAURI ? !!CUR_REPO : true; }
// Height of the pinned band THIS frame — one full row tall (it scales with
// zoom exactly like every other row; drawWorkdirBand() always draws it
// layout.rowH tall) when it's actually being shown, else 0. Every place that
// converts a row index to an on-screen y, or a screen y back to a row
// index, must add/subtract this — real rows get a genuine slot BELOW the
// fixed header instead of sharing one with it. Exported via bridge.ts so
// the ⌘K and bisect-drawer "scroll a row into view" call sites (which live
// outside this file) can stay consistent with it too.
function bandH(){ return workdirAvailable()?layout.rowH:0; }
function hitTest(mx,my){
  const rowH=layout.rowH, bh=bandH();
  // The pinned band lives in FIXED screen space (independent of
  // state.scrollTop, same trick the ribbon uses) at the very top of the
  // viewport — check it before falling through to the real-row math below.
  // onDot:false so a pointerdown here is never mistaken for the start of a
  // cherry-pick/merge drag (see the pointermove handler).
  if(bh>0&&my>=0&&my<bh) return {row:-2,lane:0,onDot:false,x:laneX(0),y:bh*0.5};
  // Real rows start at screen y=bh (the header's own height) — subtract it
  // BEFORE dividing by rowH, or every row reads one slot too high, and row 0
  // becomes unreachable/mis-hit exactly like the bug this fixes.
  const row=Math.floor((state.scrollTop+(my-bh))/rowH);
  if(row<0||row>=G.N) return null;
  const lane=G.commitLane[row], x=laneX(lane), y=row*rowH+rowH*0.5-state.scrollTop+bh;
  const dx=mx-x, dy=my-y, hitR=layout.dotR+6;
  // A fold row's pill is never "on a dot": onDot is what arms a cherry-pick /
  // merge drag (and its ancestor prefetch), and a fold has no sha to pick.
  return {row,lane,onDot:!isFoldRow(row)&&(dx*dx+dy*dy)<=hitR*hitR,x,y};
}
function rel(e){const r=cv.getBoundingClientRect();return{x:e.clientX-r.left,y:e.clientY-r.top};}

// The keyboard twin of the contextmenu listener above. Ten commit operations —
// cherry-pick, merge, revert, reset, export patch, branch/tag here, three
// copies — hang off that menu and had NO keyboard opener at all, because every
// one of the app's 12 oncontextmenu handlers reads e.clientX/e.clientY and a
// synthesised event has none.
//
// The anchor is computed by INVERTING hitTest's own row math rather than
// guessing: screen y = bh + row*rowH - scrollTop, plus half a row so the menu
// hangs off the row's middle the way a click on its dot would. x is the lane
// the commit's dot sits on, so the menu appears where the eye already is.
//
// Returns false when there is nothing to open a menu ON — no selection, or the
// pinned Uncommitted band (row -2), for which none of those ten operations mean
// anything. The binding declines on false rather than swallowing the key.
function openCommitMenuForSelectedRow(){
  const row=state.selectedRow;
  if(!(row>=0)||!G||row>=G.N||isFoldRow(row)) return false; // a fold row is a run, not a commit
  const r=cv.getBoundingClientRect(), rowH=layout.rowH, bh=bandH();
  const y=r.top+bh+(row*rowH)-state.scrollTop+rowH*0.5;
  const x=r.left+laneX(G.commitLane?G.commitLane[row]:0);
  // Keep the menu on screen even when the selected row has been scrolled to
  // the very edge of the viewport.
  const cx=Math.min(Math.max(x,r.left+8),r.right-8);
  const cy=Math.min(Math.max(y,r.top+8),r.bottom-8);
  const sha=(BACKEND&&BACKEND.oids&&BACKEND.oids[row])?BACKEND.oids[row]:hhex(row);
  // No compare anchor on this path: the keyboard opens the menu FOR the
  // selected row, so the selection and the target are the same commit and
  // "Compare with …" would mean comparing it with itself (#49).
  commitMenuCtrl.openAt(CUR_REPO, sha, msgOf(row), !!(G&&G.isMerge&&G.isMerge[row]), cx, cy, null);
  return true;
}

cv.addEventListener("wheel",(e)=>{
  if(e.ctrlKey||e.metaKey){e.preventDefault();zoomAt(rel(e).y,-e.deltaY);return;}
  // Horizontal pan (see state.panX's own doc comment) — a real trackpad's
  // two-finger horizontal swipe reports as e.deltaX directly; a mouse wheel
  // (or a trackpad that doesn't) reports the traditional "hold Shift to
  // scroll sideways" gesture as e.shiftKey with the magnitude still on
  // e.deltaY, so that's read as the pan delta instead whenever deltaX itself
  // is ~0. Whichever axis actually has more magnitude wins, so a slightly
  // diagonal vertical scroll never accidentally pans too.
  const dx=(e.shiftKey&&Math.abs(e.deltaX)<1)?e.deltaY:e.deltaX;
  if(Math.abs(dx)>Math.abs(e.deltaY)){e.preventDefault();state.panTarget=clampPan(state.panTarget+dx);dirty=true;return;}
  e.preventDefault();state.scrollTarget=clampScroll(state.scrollTarget+e.deltaY);dirty=true;
},{passive:false});
function zoomAt(cy,dir){
  // Anchor on the content point under the cursor — same math as before, just
  // shifted by the header's height first. bandH() is read again AFTER
  // recomputeLayout() since the header scales with zoom exactly like every
  // other row (see bandH()'s own comment).
  const bh0=bandH(), contentY=state.scrollTop+cy-bh0, frac=contentY/layout.rowH;
  layout.zoom=Math.max(0.55,Math.min(2.4,layout.zoom*Math.exp(dir*0.0016)));
  recomputeLayout();
  state.scrollTop=state.scrollTarget=clampScroll(frac*layout.rowH-cy+bandH());
  positionTicks();
}

let down=null, sbDrag=null, colDrag=null;
// Which resizable column divider (if any) sits under screen-x `x`: the
// branch|graph divider at bcw (column layout only — there's nothing there to
// grab in inline layout, bcw is 0), or the graph|message divider at the
// last-drawn tx (both layouts — inline's persisted graph width is real and
// draggable exactly like column layout's, it's just anchored at 0 instead of
// bcw). A COL_HANDLE-px grab zone each side.
function dividerAt(x){
  // No non-empty graph, no divider (#29). lastTx is module state that only
  // renderContent writes, and renderContent early-returns (`if(N===0) return`)
  // before writing it when the graph is empty — which is exactly what closeRepo()
  // leaves behind via bootEmpty()'s truthy `{N:0}` placeholder (so a plain `!G`
  // misses it), as well as a never-opened boot (G===null). lastTx thus keeps the
  // last repo's value, so the "graph" case below would otherwise match a stale
  // lastTx, exposing an invisible col-resize strip on the empty canvas and
  // letting a drag persist a colW.graph override onto the next repo opened. A
  // divider is a property of a rendered graph, so it shouldn't resolve without
  // one — same `!G||!G.N` guard the render tick uses.
  if(!G||!G.N) return null;
  const bcw=layout.branchColW;
  if(bcw>0&&Math.abs(x-bcw)<=COL_HANDLE) return "branch";
  if(lastTx>COL_HANDLE&&Math.abs(x-lastTx)<=COL_HANDLE) return "graph";
  return null; }
// The painted chip under screen-x `mx` in `row` (inline mode). Recomputes the
// row's chip spans on demand — the SAME displayChipsFor + fitChipsWithPill layout
// drawGutterChips paints, at the shared inlineChipBounds — rather than reading a
// per-frame recorded map. Hit-testing runs on pointer events (a handful of times
// a second), not per frame (~60×/s), so the work is cheap here and nothing has to
// be retained or pruned as rows scroll (#30). Null over the "+N" pill
// (overflowPillAt covers that), over plain subject text, and everywhere in column
// mode (bcw>0), which resolves refs from its whole gutter cell and never asks
// which individual chip was hit.
function chipEntryAt(mx,row){
  if(layout.branchColW>0||!G||row<0) return null;
  const list=displayChipsFor(row);
  if(!list.length) return null;
  const {x0,xLimit,gap}=inlineChipBounds();
  const cap=showAllTags?list.length:1;
  const {placed}=fitChipsWithPill(list,cap,x0,xLimit,gap);
  for(const c of placed) if(mx>=c.x&&mx<=c.x+c.w) return c.entry;
  return null;
}
// True when screen-x `mx` is over `row`'s "+N" overflow pill (inline mode; the
// pill's span is recorded by drawGutterChips). The pill is a label surface just
// like a chip — it grows the same hover tooltip (labelAt), opens the same ref
// menu (the contextmenu handler), and cycles the row on a plain click
// (endPointer) — so all three read it through here rather than each re-testing
// the span.
function overflowPillAt(mx,row){
  const oh=overflowHit.get(row);
  return !!oh&&mx>=oh.x0&&mx<=oh.x1;
}
// The ref chip(s) at screen-x `mx` in `row`'s BRANCH/TAG gutter (column mode) or
// under a painted chip / its "+N" pill (inline mode), or null when mx isn't
// over a labelled surface — the hover-tooltip + right-click-checkout target.
// Both branches now read off displayChipsFor's single display-ordered list
// (never a separately-rotated raw ref list), so "top one = what's currently
// shown" is true in both layouts and stays true mid "+N" cycle. Column mode
// flattens every display chip's members in order (so the tooltip lists every
// co-located ref regardless of show-all-tags, same as before). Inline mode
// returns just the HOVERED chip's own refs so hover/right-click describe the
// SAME chip — except over the "+N" pill itself, where it returns the full
// list too, exactly like column mode, since that pill IS the "read what's
// hidden" affordance.
function labelAt(mx,row){
  if(!G||row<0) return null;
  if(layout.branchColW>0){
    if(mx>=layout.branchColW) return null;
    const l=displayChipsFor(row).flatMap(e=>e.refs); return l.length?l:null;
  }
  // Inline: over an actual chip, or over its "+N" overflow pill — the subject
  // text past either is not a label surface, and hovering it must not grow a
  // tooltip.
  const e=chipEntryAt(mx,row);
  if(e) return e.refs;
  if(overflowPillAt(mx,row)){ const l=displayChipsFor(row).flatMap(c=>c.refs); return l.length?l:null; }
  return null;
}
// The hover tooltip: one ref per line, each with a kind-coloured dot and a muted
// kind label, the current (top) one bolded. Built from DOM nodes (textContent,
// never innerHTML) so an exotic branch/tag name can't inject markup. Much
// clearer than the old single "a · b · c" line, especially for the hidden refs
// behind a "+N" pill.
function showLabelTip(refs,cx,cy){ const t=$("#graphLabelTip"); if(!t) return;
  if(refs&&refs.length){
    // pointermove fires this every frame over a label (either layout); only
    // rebuild the child nodes when the ref set actually changed (a new row /
    // a cycle), otherwise just reposition — no per-frame DOM churn.
    const sig=refs.map(r=>r.kind+":"+r.label).join("|");
    if(t.dataset.sig!==sig){
      t.dataset.sig=sig; t.textContent="";
      refs.forEach((r,i)=>{
        const line=document.createElement("div"); line.className="rt-row"+(i===0?" cur":"");
        const dot=document.createElement("span"); dot.className="rt-dot"; dot.style.background=refKindColor(r.kind); line.appendChild(dot);
        const name=document.createElement("span"); name.className="rt-name"; name.textContent=r.label; line.appendChild(name);
        const kind=document.createElement("span"); kind.className="rt-kind"; kind.textContent=refKindLabel(r.kind); line.appendChild(kind);
        t.appendChild(line);
      });
    }
    t.style.left=(cx+13)+"px"; t.style.top=(cy+15)+"px"; t.style.display="block";
  } else { t.style.display="none"; t.dataset.sig=""; }
}
// showLabelTip's one-line sibling (a fold row's hover), same tip element and
// the same rebuild-only-on-change rule.
function showTextTip(text,cx,cy){ const tip=$("#graphLabelTip"); if(!tip) return;
  const sig="text:"+text;
  if(tip.dataset.sig!==sig){ tip.dataset.sig=sig; tip.textContent="";
    const line=document.createElement("div"); line.className="rt-row"; line.textContent=text; tip.appendChild(line); }
  tip.style.left=(cx+13)+"px"; tip.style.top=(cy+15)+"px"; tip.style.display="block";
}
// The hovered label's branch history (see BranchTrace): the row whose labels
// are hovered, traced lazily as draw() asks about visible rows. Every label on a
// row points at that row's commit, so the row is the whole key. Turning it on
// waits BRANCH_HI_DELAY_MS; turning it off is immediate.
let branchHi=null, branchHiSha="", branchHiTimer=0, branchHiPending=-1;
function setBranchHi(row){
  if(row>=0&&row===branchHiPending) return; // already waiting on this row: pointermove fires every frame
  clearTimeout(branchHiTimer); branchHiPending=-1;
  if(row<0){ if(branchHi){ branchHi=null; dirty=true; } return; }
  if(branchHi&&branchHi.from===row&&branchHi.g===G) return;
  branchHiPending=row;
  branchHiTimer=setTimeout(()=>{ branchHiPending=-1;
    if(G&&row<G.N&&state.hoverRow===row){ branchHi=new BranchTrace(G,row); branchHiSha=hhex(row); dirty=true; } },BRANCH_HI_DELAY_MS);
}
// The trace for the graph on screen — a new G (a streamed batch, a reload) is
// re-traced from the same row while that row is still the same commit (a
// streamed batch only appends), and dropped otherwise.
function branchHiNow(){
  if(!branchHi||!G) return null;
  if(branchHi.g!==G) branchHi=(branchHi.from<G.N&&hhex(branchHi.from)===branchHiSha)?new BranchTrace(G,branchHi.from):null;
  return branchHi;
}
cv.addEventListener("pointerdown",(e)=>{
  // Primary (left) button only — a right-click (button 2, or a middle-click)
  // must never arm `down`/a potential drag. Without this, right-clicking
  // directly on a commit's dot would arm a drag exactly like a left-click,
  // and any tiny mouse movement before the button lifts would turn it into
  // a live cherry-pick/merge gesture racing the "contextmenu" listener below
  // — two actions from one right-click. Returning here before anything else
  // runs (focus/capture/hitTest/`down=`) keeps this purely additive: it only
  // excludes non-primary-button presses, every left-click path (row select,
  // scrollbar drag, cherry-pick/merge drag, panning) is untouched.
  if(e.button!==0) return;
  cv.focus(); cv.setPointerCapture(e.pointerId); const p=rel(e), g=scrollbarGeom(view.cssH,view.cssW);
  state.pointerActive=true;
  showLabelTip(null);   // a press starts a drag/select — drop the hover tooltip
  setBranchHi(-1);
  if(g&&p.x>=g.x-4){sbDrag={grab:p.y-g.thumbY,thumbH:g.thumbH};return;}
  // Column resize: a grab on a divider begins a width drag (never a row-select /
  // scroll / cherry-pick), captured before `down` is armed below.
  const dv=dividerAt(p.x);
  if(dv){ colDrag={which:dv,x0:p.x,bcw0:layout.branchColW,tx0:lastTx}; cv.style.cursor="col-resize"; return; }
  down={x0:p.x,y0:p.y,st0:state.scrollTarget,panX0:state.panTarget,hit:hitTest(p.x,p.y),moved:false};
  // Fire the real-ancestor-set fetch as early as possible (see
  // primeDragAncestors' own doc comment) — pointerdown, not the first
  // pointermove past the drag threshold, so it has the most possible time to
  // land before legalPick/legalMerge's first per-frame check actually needs
  // it. Harmless if this press never turns into a real drag (a plain click).
  if(down.hit&&down.hit.onDot) primeDragAncestors(down.hit.row);
});
cv.addEventListener("pointermove",(e)=>{
  const p=rel(e);
  if(sbDrag){const H=view.cssH, frac=(p.y-sbDrag.grab)/(H-sbDrag.thumbH);
    state.scrollTarget=state.scrollTop=clampScroll(Math.max(0,Math.min(1,frac))*state.maxScroll);dirty=true;return;}
  if(colDrag){ const dx=p.x-colDrag.x0;
    if(colDrag.which==="branch"){ colW.branch=colDrag.bcw0+dx; recomputeLayout(); }
    else { colW.graph=(colDrag.tx0+dx)-layout.branchColW; }
    cv.style.cursor="col-resize"; dirty=true; return; }
  if(down){
    const dx=p.x-down.x0, dy=p.y-down.y0; if(!down.moved&&Math.hypot(dx,dy)>4)down.moved=true;
    if(down.hit&&down.hit.onDot){ const t=hitTest(p.x,p.y), tRow=t?t.row:null;
      // Hold Shift while dragging to MERGE the source commit/branch tip into
      // HEAD instead of cherry-picking it — same gesture, one modifier key
      // distinguishes the two ops (mirrors e.g. Finder's option-drag-to-copy).
      // Read live every move so toggling Shift mid-drag updates the ghost.
      const isMerge=!!e.shiftKey;
      const legal=isMerge?legalMerge(down.hit.row,tRow):legalPick(down.hit.row,tRow);
      state.drag={source:down.hit.row,x:p.x,y:p.y,target:tRow,legal:legal.ok,op:isMerge?"merge":"pick"};
      updateGhost(down.hit.row,tRow,legal,isMerge); dirty=true;
    } else if(down.moved){ state.scrollTarget=clampScroll(down.st0-dy); state.panTarget=clampPan(down.panX0-dx); dirty=true; }
    return;
  }
  const h=hitTest(p.x,p.y), nr=h?h.row:-1; if(nr!==state.hoverRow){state.hoverRow=nr;dirty=true;}
  // Full branch/tag name tooltip when hovering a ref label in either layout —
  // the gutter cell in column mode, a chip or its "+N" pill inline — and a
  // pointer cursor there to hint it's clickable (right-click = checkout).
  const lbl = h ? labelAt(p.x, h.row) : null;
  // A fold row (focus mode) has no labels; anywhere on it shows how many
  // commits it holds and that a click expands them.
  const fold = h && !lbl ? foldAt(h.row) : null;
  if(fold) showTextTip(t("graph.fold_tip",foldParams(fold)), e.clientX, e.clientY);
  else showLabelTip(lbl, e.clientX, e.clientY);
  setBranchHi(lbl ? h.row : -1);
  cv.style.cursor=dividerAt(p.x)?"col-resize":((lbl||fold)?"pointer":(h&&h.onDot?"grab":"default"));
});
function endPointer(e){
  const p=rel(e);
  if(sbDrag){sbDrag=null;state.pointerActive=false;return;}
  if(colDrag){colDrag=null;state.pointerActive=false;cv.style.cursor="default";saveColW();return;}
  if(down){
    // A clean click on a row's "+N" overflow pill cycles that row's labels
    // (bringing the next hidden ref to the front) instead of selecting — the
    // pill is a distinct affordance, so it leaves the current selection alone.
    if(!down.moved&&down.hit&&down.hit.row>=0&&overflowPillAt(p.x,down.hit.row)){
      cycleRefs(down.hit.row); down=null; state.pointerActive=false; return; }
    // A click on a fold row expands it in place (select first, so the panel
    // shows the run while the reload streams; expandFold then hands the
    // selection to the run's newest commit).
    if(!down.moved&&down.hit){ if(down.hit.row===-2) selectWorkdir(); else { select(down.hit.row); if(isFoldRow(down.hit.row)) expandFold(down.hit.row); } }
    else if(!down.moved&&!down.hit) deselect();
    else if(state.drag){
      const isMerge=state.drag.op==="merge", t=hitTest(p.x,p.y), tRow=t?t.row:null;
      const legal=isMerge?legalMerge(state.drag.source,tRow):legalPick(state.drag.source,tRow);
      if(tRow!=null&&legal.ok){
        // Keep the ghost on screen (relabeled "pending") for the duration of
        // the pick/merge instead of tearing it down on this same tick — it
        // used to vanish the instant the drop was accepted, leaving nothing
        // visible for however long the actual IPC call + resolver.startPick/
        // startMerge took to settle (a real conflict modal doesn't appear
        // until then either).
        if(ghostEl){ ghostEl.classList.add("pending"); $(".reason",ghostEl).textContent=isMerge?"Merging…":"Picking…"; }
        const op=isMerge?mergeCommit(state.drag.source,tRow):cherryPick(state.drag.source,tRow);
        op.finally(removeGhost);
        state.drag=null; down=null; state.pointerActive=false; dirty=true;
        return;
      }
    }
  }
  removeGhost(); state.drag=null; down=null; state.pointerActive=false; dirty=true;
}
cv.addEventListener("pointerup",endPointer); cv.addEventListener("pointercancel",endPointer);
cv.addEventListener("pointerleave",()=>{ showLabelTip(null); setBranchHi(-1); });
// Double-click a commit row -> jump straight to the full-page diff popup
// (detailCtrl.expandDiff(), the same modal .diff-file-h's own "Expand diff"
// button already opens) instead of making that a separate, required second
// click after a plain single-click just selects the row. select(row) first
// (harmless/idempotent if the row's own pointerup already selected it via
// endPointer above — a dblclick is always preceded by two real click
// sequences) so this works even if the two clicks of the dblclick landed on
// a row that, for whatever reason, isn't already the selected one.
// Ignored for anywhere that isn't a real commit row (row<0), same guard
// contextmenu's own listener below uses.
cv.addEventListener("dblclick",(e)=>{
  const p=rel(e);
  // Double-click a column divider to reset that column back to its auto width.
  const dv=dividerAt(p.x);
  if(dv){ if(dv==="branch") colW.branch=null; else colW.graph=null; saveColW(); recomputeLayout(); dirty=true; return; }
  const hit=hitTest(p.x,p.y);
  if(!hit) return;
  // The pinned "Uncommitted changes" band (sentinel row -2) gets the same
  // gesture as a commit row: select it, then open its expanded diff. It has to
  // be handled before the row<0 guard below, which exists to ignore the other
  // negative sentinels.
  if(hit.row===-2){ selectWorkdir(); workdirCtrl.expandDiff(); return; }
  if(hit.row<0||isFoldRow(hit.row)) return; // a fold row has no diff — its first click already expanded it
  select(hit.row);
  detailCtrl.expandDiff();
});
// Commit-row context menu (src/islands/commitmenu) — the canvas's first-ever
// "contextmenu" listener (there was previously NO per-commit-row menu at all;
// see that island's own header). preventDefault so the native OS/browser menu
// never shows; ignore anywhere that isn't a real commit row (row<0 — either
// empty canvas space, hitTest()'s null, or the pinned "Uncommitted changes"
// band's row:-2 sentinel — none of cherry-pick/merge/revert/branch/tag make
// sense there). select(row) first so the Detail panel reflects the
// right-clicked commit exactly like a left-click would — consistent visual
// feedback before the menu even opens. sha resolution mirrors cherryPick()/
// mergeCommit()'s own line below (real BACKEND row sha, else hhex(row) in
// design mode).
cv.addEventListener("contextmenu",(e)=>{
  e.preventDefault();
  const p=rel(e), hit=hitTest(p.x,p.y);
  if(!hit||hit.row<0) return;
  const row=hit.row;
  if(isFoldRow(row)) return; // a run of commits: no commit menu, no refs to manage
  // BEFORE select(row) below retargets it. Right-clicking a row SELECTS it, so
  // by the time the commit menu is opened `state.selectedRow` is already this
  // row — reading the compare anchor (#49) down there compared a commit with
  // itself and the menu item never appeared at all.
  const prevSelectedRow=state.selectedRow;
  select(row);
  showLabelTip(null);
  // Right-click a ref label — the gutter cell in column mode, the clicked chip
  // inline — opens a menu keyed off what kind of ref is there: a LOCAL BRANCH
  // label (kind "head" = the current branch (isCurrent), "branch" = another
  // local branch) opens the sidebar's full branch-management menu (checkout /
  // push / merge / rebase / reset / delete) at the cursor, reusing it verbatim;
  // a REMOTE label opens the sidebar's remote-branch menu and a TAG label its
  // tag menu (see below). Anywhere else on the row (the commit dot or message)
  // → the commit menu below.
  const inGutter=layout.branchColW>0&&p.x<layout.branchColW;
  const chip=layout.branchColW>0?null:chipEntryAt(p.x,row);
  // The inline "+N" pill counts as a label surface here too — it already grows
  // the row's full ref tooltip on hover (labelAt), so right-clicking it landing
  // on the COMMIT menu read as a dead spot, and column mode resolves a ref from
  // anywhere in its gutter cell including the pill.
  const onPill=layout.branchColW===0&&overflowPillAt(p.x,row);
  if(inGutter||chip||onPill){
    // Column mode keeps its whole-cell behaviour (any local branch on the row),
    // and so does the "+N" pill — it stands for the row, being the "read what's
    // hidden" affordance rather than one ref. Inline chips resolve to the
    // CLICKED chip's own member refs instead, so right-clicking an unmatched
    // origin/x chip can't open the menu of an unrelated local.
    //
    // The whole-row pool is the DISPLAY list, not the raw backend order, so
    // this menu names the same branch labelAt's tooltip just bolded. With raw
    // order the two could disagree the moment a row is cycled: on a commit
    // carrying both `main` (head) and `feat`, one "+N" click makes the tooltip
    // bold `feat` while backend order (head before branch) still handed this
    // menu `main` — i.e. you saw one branch highlighted and got another's
    // delete/reset menu.
    const pool=chip?chip.refs:displayChipsFor(row).flatMap(c=>c.refs);
    const br=pool.find(r=>r&&(r.kind==="branch"||r.kind==="head"));
    if(br){ sidebarCtrl.openMenuAt(br.label, br.kind==="head", null, e.clientX, e.clientY); return; }
    // A remote-tracking branch label (e.g. origin/main, upstream/3.13) → the
    // sidebar's remote-branch menu (checkout / merge / rebase / compare /
    // copy name), the one right-clicking that remote in the sidebar opens.
    const rem=pool.find(r=>r&&r.kind==="remote");
    if(rem){ sidebarCtrl.openRemoteMenuAt(rem.label, e.clientX, e.clientY); return; }
    // A tag label → the sidebar's tag menu, likewise.
    const tag=pool.find(r=>r&&r.kind==="tag");
    if(tag){ sidebarCtrl.openTagMenuAt(tag.label, e.clientX, e.clientY); return; }
  }
  // Full oid (BACKEND.oids[row]), not the short display sha, so the menu's
  // "Copy full SHA" really copies the full hash and git ops get an unambiguous
  // ref (#43). openAt derives shortSha from it via slice(0,7).
  // One resolver for BOTH endpoints. They used to be spelled separately and
  // drifted immediately: the anchor's copy lacked the design-mode hhex(row)
  // fallback, so "Compare with …" could never appear without a real backend.
  const shaOfRow=(r)=>(BACKEND&&BACKEND.oids&&BACKEND.oids[r])?BACKEND.oids[r]:((BACKEND&&BACKEND.rows[r])?BACKEND.rows[r].sha:hhex(r));
  const sha=shaOfRow(row);
  // The commit that was selected BEFORE this right-click is the compare anchor
  // (#49) — right-clicking a second row offers "Compare with <that one>…".
  // Resolved the same way as `sha` above (full oid), and left null when nothing
  // was selected, when the pinned Uncommitted band (-2) was, or when it was
  // this same row — openAt drops an anchor equal to the target on its own as a
  // second guard.
  // A fold row isn't one either: its oid is only its first member's.
  const anchor=(prevSelectedRow>=0&&prevSelectedRow!==row&&!isFoldRow(prevSelectedRow))?shaOfRow(prevSelectedRow):null;
  commitMenuCtrl.openAt(CUR_REPO, sha, msgOf(row), !!(G&&G.isMerge&&G.isMerge[row]), e.clientX, e.clientY, anchor);
});
cv.addEventListener("keydown",(e)=>{
  const rowH=layout.rowH;
  if(e.key==="ArrowDown")state.scrollTarget=clampScroll(state.scrollTarget+rowH);
  else if(e.key==="ArrowUp")state.scrollTarget=clampScroll(state.scrollTarget-rowH);
  else if(e.key==="PageDown")state.scrollTarget=clampScroll(state.scrollTarget+view.cssH*0.9);
  else if(e.key==="PageUp")state.scrollTarget=clampScroll(state.scrollTarget-view.cssH*0.9);
  else if(e.key==="Home")state.scrollTarget=0; else if(e.key==="End")state.scrollTarget=state.maxScroll;
  // Zoom keys take an EXACT mask: ⌘+ / ⌘- / Ctrl+- are the webview's own page
  // zoom and must reach it, and ⌥- is nothing at all — all three zoomed the
  // graph here. Shift is not excluded: "+" IS Shift+= on a US layout.
  // Deliberately e.key and not e.code: e.code is a physical position, and "+"
  // sits on BracketRight on QWERTZ, so only the glyph is portable.
  else if((e.key==="+"||e.key==="="||e.key==="-")&&!e.metaKey&&!e.ctrlKey&&!e.altKey){
    zoomAt(view.cssH/2, e.key==="-" ? -120 : 120);
  }
  else return; e.preventDefault(); dirty=true;
});

// Real ancestor set for the currently-dragged commit — see isAncestorTarget's
// own doc comment for why this exists (row-index alone can't tell "ancestor"
// from "just happens to sit lower on screen" across branches) and
// primeDragAncestors' for how/when it's populated. `shas:null` means "no real
// answer yet for this source row" (fetch still in flight, failed, or — in
// design-mode preview — never coming at all, no real backend to ask).
let dragAncestors={srcRow:null,shas:null};
// Called ONCE per drag gesture, at pointerdown (see the "pointerdown"
// listener below) — NOT per-hover-frame, since legalPick/legalMerge run
// every frame for every visible row while a drag is active (see draw()'s own
// call site) and a live drag can't afford an IPC round trip that often.
// Resets `shas` to null immediately so any legality check before the fetch
// lands correctly falls back to the approximation for the (possibly new)
// source row, rather than briefly reusing a previous drag's stale answer.
function primeDragAncestors(srcRow){
  dragAncestors={srcRow,shas:null};
  if(!IN_TAURI||!CUR_REPO) return; // design-mode preview: no real backend to ask, stays on the approximation forever
  const srcSha=(BACKEND&&BACKEND.rows[srcRow])?BACKEND.rows[srcRow].sha:hhex(srcRow);
  commands.ancestorsOf(CUR_REPO,srcSha).then(res=>{
    if(dragAncestors.srcRow!==srcRow) return; // superseded by a newer drag before this landed
    if(res.status==="ok") dragAncestors={srcRow,shas:new Set(res.data)};
  }).catch(()=>{}); // best-effort — a failed fetch just keeps the approximation, same as "not loaded yet"
}
// Is `tgt` an ancestor of `src` (illegal drop target for both cherry-pick and
// merge)? Uses the real, precomputed set from primeDragAncestors when it's
// ready for this exact source row; otherwise falls back to the OLD
// approximation (a target strictly BELOW the source — larger row index —
// reads as an ancestor). That approximation is exactly right on a single
// unbranched line, but wrong in general: row order interleaves EVERY branch
// by time/topology, so a commit on a totally unrelated branch can easily
// sit at a larger row index than the source without being its ancestor at
// all — silently rejecting one of the most common real cherry-pick/merge
// uses (taking a commit onto a different branch) whenever the target
// happened to land lower on screen. The fallback only covers the brief
// window before the real set arrives (or design-mode preview, forever).
function isAncestorTarget(src,tgt){
  if(dragAncestors.srcRow===src&&dragAncestors.shas){
    const tgtSha=(BACKEND&&BACKEND.rows[tgt])?BACKEND.rows[tgt].sha:hhex(tgt);
    return dragAncestors.shas.has(tgtSha);
  }
  return tgt>src;
}
// `resolver.busy` check comes first in both: without it, a second drag could
// start (and show a fully "legal" green ghost, and animate a drop) while a
// PRIOR pick/merge was still resolving — resolver.startPick/startMerge would
// then silently no-op via their own re-entrancy guard, dropping the second
// gesture on the floor with zero visible feedback. Marking it illegal here
// instead surfaces a real reason in the ghost tooltip.
function legalPick(src,tgt){
  if(resolver.busy) return {ok:false,why:"a pick/merge is already in progress"};
  if(tgt===-2) return {ok:false,why:"drop on a commit, not the working tree"};
  if(tgt==null) return {ok:false,why:"drop on a commit"};
  if(isFoldRow(src)||isFoldRow(tgt)) return {ok:false,why:t("graph.drop_on_fold")}; // no sha to pick or to test ancestry with
  if(tgt===src) return {ok:false,why:"onto itself"};
  // A merge commit IS cherry-pickable now — resolver.startPick asks which
  // parent is the mainline (git's `-m`) before running. (Was rejected here.)
  if(isAncestorTarget(src,tgt)) return {ok:false,why:"target is an ancestor"};
  return {ok:true,why:(G&&G.isMerge&&G.isMerge[src]?"pick merge → ":"→ ")+hhex(tgt)};
}
/* merge legality: mirrors legalPick's spirit (dropping onto an ancestor or
   onto itself is illegal) — but unlike cherry-pick, merging a merge commit's
   tip is perfectly legal, so there is no isMerge(src) rejection here. */
function legalMerge(src,tgt){
  if(resolver.busy) return {ok:false,why:"a pick/merge is already in progress"};
  if(tgt===-2) return {ok:false,why:"drop on a commit, not the working tree"};
  if(tgt==null) return {ok:false,why:"drop on a commit"};
  if(isFoldRow(src)||isFoldRow(tgt)) return {ok:false,why:t("graph.drop_on_fold")};
  if(tgt===src) return {ok:false,why:"onto itself"};
  if(isAncestorTarget(src,tgt)) return {ok:false,why:"target is an ancestor"};
  return {ok:true,why:"⇄ "+hhex(tgt)};
}
let ghostEl=null;
function updateGhost(src,tgt,legal,isMerge){
  if(!ghostEl){ghostEl=document.createElement("div");ghostEl.className="cp-ghost";
    ghostEl.innerHTML='<span class="g-dot"></span><span class="spinner"></span><span class="lbl"></span><span class="reason"></span>';document.body.appendChild(ghostEl);}
  const d=state.drag; ghostEl.style.left=(cv.getBoundingClientRect().left+d.x+12)+"px";
  ghostEl.style.top=(cv.getBoundingClientRect().top+d.y+12)+"px";
  ghostEl.classList.toggle("illegal",!legal.ok);
  ghostEl.classList.toggle("merge",!!isMerge);
  $(".lbl",ghostEl).textContent=(isMerge?"merge ":"pick ")+hhex(src);
  $(".reason",ghostEl).textContent=legal.ok?legal.why:"✕ "+legal.why;
}
function removeGhost(){ if(ghostEl){ghostEl.remove();ghostEl=null;} }
async function cherryPick(src,dst){
  const srcSha=(BACKEND&&BACKEND.rows[src])?BACKEND.rows[src].sha:hhex(src);
  if(!IN_TAURI){ resolver.openDemo(srcSha); return; }   // ---- design-mode demo ----
  const recordOrigin=loadSettings().cherryPickRecordOriginDefault;
  await resolver.startPick(CUR_REPO, srcSha, recordOrigin);  // ---- real pick onto HEAD (Svelte island) ----
}
async function mergeCommit(src,dst){
  const srcSha=(BACKEND&&BACKEND.rows[src])?BACKEND.rows[src].sha:hhex(src);
  if(!IN_TAURI){ resolver.openDemo(srcSha,"merge"); return; }   // ---- design-mode demo ----
  await resolver.startMerge(CUR_REPO, srcSha);  // ---- real merge into HEAD (Svelte island) ----
}


/* ============================================================
   6) SAFETY MANAGER (engine) + TAMA (its face). Snapshots, op-log
      and undo run in EVERY mascot mode; Tama only decides whether
      she wakes and what one sentence she says.
   ============================================================ */
// Ref -> its display suffix, e.g. "refs/gitgui/backup/1783884395-123456789-2"
// -> "1783884395-123456789-2" — mirrors src-tauri's own `short_backup()`
// (git_bisect.rs/git_merge.rs/…), used everywhere else a backup ref is shown
// to the user. A blind `.slice(-8)` (the old code here) lands mid-number on
// this ref shape and prints a meaningless fragment like "28000-12".
function shortBackup(ref){ const i=ref.lastIndexOf("/"); return i<0?ref:ref.slice(i+1); }
const Safety={ count:214, lastAt:performance.now()-2*60*1000, snaps:[], pad(n){return String(n).padStart(2,"0");},
  // Single point that writes #undoCount AND toggles #undoBtn's disabled
  // state — there's genuinely nothing for Undo to do at zero snapshots
  // (globalUndo mirrors this same zero-check for the ⌘Z shortcut, which
  // bypasses a disabled button entirely).
  updateBadge(){ const n=IN_TAURI?this.snaps.length:this.count; $("#undoCount").textContent=n; $("#undoBtn").disabled=n===0; },
  seal(){ if(IN_TAURI){ const s=this.snaps[0]; return { ref: s?s.ref:"refs/gitgui/backup/-", hash: s?s.sha:"" }; }
    this.count++; this.lastAt=performance.now();
    const d=new Date();
    const ts=d.getFullYear()+"-"+this.pad(d.getMonth()+1)+"-"+this.pad(d.getDate())+"T"+this.pad(d.getHours())+"-"+this.pad(d.getMinutes())+"-"+this.pad(d.getSeconds());
    this.updateBadge();
    return {ref:"refs/gitgui/backup/"+ts, hash:hhex(this.count*7+3)}; },
  async refresh(){ if(!IN_TAURI||!CUR_REPO) return;
    try{ const s=await tinvoke("list_snapshots",{path:CUR_REPO});
      this.snaps=Array.isArray(s)?s.slice():[];
      this.updateBadge();
      Tama._tele(); positionTicks(); sidebarCtrl.setSnapshots(this.snaps);
    }catch(e){ console.error("list_snapshots",e); } },
  teleCount(){ return IN_TAURI ? this.snaps.length : this.count; },
  teleAgo(){ if(IN_TAURI){ return this.snaps.length ? relTime(this.snaps[0].ts).replace(" ago","") : "—"; }
    const m=Math.max(0,Math.round((performance.now()-this.lastAt)/60000)); return m<1?"just now":m+"m"; } };

// Additive, subscribable event bus for every Tama event. TamaMascot.event()
// emit()s here at the TOP of its switch (see below), so islands can observe the
// exact same stream the mascot reacts to WITHOUT touching the ~28 existing
// `bridge.tama.event(...)` call sites. Declared as a MID-FILE `export const`
// (same live-binding shape as CUR_REPO/NAV_STACK) so bridge.ts's
// `export { tamaBus } from "./main"` re-exports it cleanly. A subscriber that
// throws is isolated (logged, iteration over a snapshot) — it can never break
// emit() or the app, and never blocks the mascot's own reaction or Safety.seal.
// NOTE ordering: emit() fires at the TOP of event(), BEFORE the switch runs
// Safety.seal()/the pose change — so a subscriber observes PRE-reaction state.
// Future consumers (PER-43 hooks / PER-46 reactions) should read what they need
// from `payload`, not from Safety/DOM globals (not yet updated at emit time),
// and must stay observe-only (never re-enter Tama.event() from a subscriber).
export const tamaBus = (() => { const subs = []; return { subscribe(fn){ subs.push(fn); return () => { const i = subs.indexOf(fn); if (i >= 0) subs.splice(i, 1); }; }, emit(name, payload){ for (const fn of subs.slice()) { try { fn(name, payload); } catch (e) { console.error("tamaBus subscriber failed", e); } } } }; })();

// ── Tama skin overlay (PER-47) ──────────────────────────────────────────────
// The model uses its still render for small badges. Image skins can
// override any subset of the eight original poses.
export function tamaPose(key){ return TAMA_IMG[key]; }
export const applyTamaSkin = (poses, voicePitch) => {
  TAMA_IMG = { ...painted, ...poses };
  setVoicePitch(voicePitch ?? 1);
  repaintTamaSkin(false);
};
export const clearTamaSkin = () => {
  TAMA_IMG = isWinter() ? winterStills : stills;
  setVoicePitch(1);
  repaintTamaSkin(true);
};
// The winter theme dresses the 3D Tama. Image skins keep their own artwork.
function dressTama(){
  if(modelMode){ TAMA_IMG=isWinter()?winterStills:stills; repaintTamaImages(); }
  window.dispatchEvent(new Event("tama-outfit"));
}
function repaintTamaSkin(model){
  modelMode=model;
  syncPortraitMotion();
  document.body.classList.toggle("tama-model",model);
  if(model) {
    stopTamaIdleLoop();
    Tama.spriteWrap.style.transform="";
    Tama.spriteWrap.classList.remove("glance");
    if(Tama.nook.dataset.state==="sleep") Tama.set("idle");
  } else if(activeTamaMotionPreset==="lively") startTamaIdleLoop();
  repaintTamaImages();
}
function repaintTamaImages(){
  const spr=$("#sprite"); if(spr && spr.dataset.pose) spr.src=tamaPose(spr.dataset.pose);
  const d=$("#dangerTamaImg"); if(d) d.src=tamaPose("alarm");
  const c=$("#tamaCheerImg"); if(c) c.src=tamaPose("happy");
}

// ── Tama pose overrides + motion presets (PER-54) ───────────────────────────
// Purely additive, frontend-only customization. Both settings default to their
// no-op value, so with NO override map AND the "default" preset the mascot
// behaves byte-for-byte as before. The Settings island persists these in
// localStorage (gitcat.settings) and drives them through
// bridge.setTamaPoseOverrides / bridge.setTamaMotionPreset (re-exported from
// bridge.ts, same live-binding shape as applyTamaSkin/tamaBus). Declared BEFORE
// `class TamaMascot` / `new TamaMascot(...)` so the constructor's own
// set("idle") already reads them at their initial (no-op) values — no TDZ.
const TAMA_POSE_KEYS = new Set(["hero","curious","confident","thinking","happy","alarm","shocked","sleep"]);
// FSM-state -> poseKey. EMPTY = no overrides = the built-in POSE map below.
// set() resolves `activeTamaPoseOverrides[state] ?? POSE[state]` (see _pose()).
let activeTamaPoseOverrides = {};
// Motion preset: scales the sticky/dwell auto-revert hold and swaps the idle
// behavior. scale 1 + no idle loop == today's "default".
let activeTamaMotionPreset = "default";
let tamaDwellScale = 1;

class TamaMascot{
  static STATES={idle:{sticky:false},sleep:{sticky:false},hint:{sticky:false,dwell:3200},thinking:{sticky:true},warn:{sticky:true},danger:{sticky:true},celebrate:{sticky:false,dwell:3600},rescue:{sticky:true},
    // confused: a real operation FAILURE (see warn() below — distinct from
    // "warn", which stays reserved for a pre-mutation CAUTION via
    // mutation.caution; both used the same pose before this split).
    confused:{sticky:true},
    // curious: a fresh repo just finished loading — see openRepo()'s success
    // path. Non-sticky/dwell like "hint" (which it replaces there): settles
    // back to idle on its own once the toast's dwell elapses.
    curious:{sticky:false,dwell:3200},
    // syncing: fetch/pull/push specifically — see doFetch/doPull/doPush,
    // which used the generic "thinking" pose before this split (still used
    // by every OTHER long op: bisect sweeps, filter-repo, …).
    syncing:{sticky:true},
    // greeting: no repo open (cold boot or Close Repository) — see
    // bootEmpty(). Non-sticky/dwell like "celebrate": settles back to idle
    // (which just sits there, since idle IS the resting look while empty).
    greeting:{sticky:false,dwell:3600}};
  // Maps each FSM state to one of TAMA_IMG's 8 painted poses — see
  // main.ts's own TAMA_IMG comment + the redesign's pose-mapping table for
  // why each pairing was chosen (fewer poses than states; several states
  // intentionally share one).
  static POSE={idle:"curious",sleep:"sleep",hint:"curious",thinking:"thinking",warn:"shocked",danger:"alarm",celebrate:"happy",rescue:"confident",confused:"shocked",curious:"curious",syncing:"thinking",greeting:"hero"};
  constructor(el){this.nook=el.nook;this.sprite=el.sprite;this.spriteWrap=el.spriteWrap;this.line=el.line;this.tele=el.tele;this.topToast=el.topToast;
    this.sticky=null;this.toastT=null;this.topToastT=null;this.topToastObs=null;this.dwellT=null;this._animT=null;this._animDirty=false;this.reduced=matchMedia("(prefers-reduced-motion:reduce)").matches;this.set("idle");this._teleLoop();}
  // Only touches the portrait's `src` when the resolved pose actually
  // changed (several states share one pose — see POSE above) — a real
  // "pop" (shrink+fade out via .swap, swap src, overshoot back in via
  // .swap-in — see index.html's own spriteSwapOut/spriteSwapIn keyframes),
  // skipped entirely under reduced-motion (immediate swap, no animation).
  set(s){clearTimeout(this.dwellT);this._stopAnimation();const cfg=TamaMascot.STATES[s]||TamaMascot.STATES.idle;
    const pose=this._pose(s);
    if(this.sprite.dataset.pose!==pose){
      this.sprite.dataset.pose=pose;
      if(modelMode || this.reduced){ this.sprite.src=tamaPose(pose); }
      else{
        this.sprite.classList.remove("swap-in"); this.sprite.classList.add("swap");
        setTimeout(()=>{
          this.sprite.src=tamaPose(pose);
          this.sprite.classList.remove("swap");
          void this.sprite.offsetWidth;
          this.sprite.classList.add("swap-in");
          setTimeout(()=>this.sprite.classList.remove("swap-in"),240);
        },110);
      }
    }else if(this._animDirty){ this.sprite.src=tamaPose(pose); } // an idle animation left a non-resting frame on the same pose — restore it
    this._animDirty=false;
    // Sound plays on a real FSM-STATE change, not a pose change (several
    // states above intentionally share one pose) — captured before
    // overwriting dataset.state so re-entering the same state (e.g. two
    // "warn" calls in a row) doesn't replay the chime.
    const prevState=this.nook.dataset.state;
    this.nook.dataset.state=s;
    respondToGit(s);
    if(prevState!==s){const kind=STATE_SOUND[s];if(kind)playTamaSound(kind);}
    // Completion toasts must not resurrect the loading pose when they
    // expire. Temporary hints and sticky safety warnings keep priority.
    if((s==="curious" || s==="celebrate" || s==="greeting") &&
       (this.sticky==="thinking" || this.sticky==="syncing")) this.sticky=null;
    if(cfg.sticky)this.sticky=s;
    if(!cfg.sticky&&cfg.dwell)this.dwellT=setTimeout(()=>this.set(this.sticky||"idle"),cfg.dwell*tamaDwellScale);
    if(!cfg.sticky&&!cfg.dwell)this.sticky=null;}
  // PER-54: resolve a state's pose through the active override map, falling
  // back to the built-in POSE table (and "curious" for any unknown state, as
  // before). Empty override map => identical to `TamaMascot.POSE[s]||"curious"`.
  _pose(s){return activeTamaPoseOverrides[s] ?? TamaMascot.POSE[s] ?? "curious";}
  // PER-54: repaint the CURRENT state's pose immediately (no swap animation),
  // so a live override change from Settings shows without waiting for the next
  // FSM transition — same immediate-swap shape as repaintTamaSkin().
  repaintCurrentPose(){const pose=this._pose(this.nook.dataset.state);if(this.sprite.dataset.pose!==pose){this.sprite.dataset.pose=pose;this.sprite.src=tamaPose(pose);}}
  // PER-54 animation runner: step the sprite through a sequence of poseKeys via
  // tamaPose() on a timer. INTERRUPTIBLE — set() calls _stopAnimation() at its
  // top, so any real state change cancels a running animation cleanly. Skipped
  // entirely under reduced-motion. loop=true keeps cycling (the idle behavior);
  // loop=false plays the sequence once. Only touches .src (never dataset.pose),
  // so set()'s restore path (_animDirty) repaints the resting frame afterward.
  playTamaAnimation(frames,frameMs,loop){this._stopAnimation();if(modelMode||this.reduced)return;if(!Array.isArray(frames))return;const seq=frames.filter(f=>TAMA_POSE_KEYS.has(f));if(!seq.length)return;const ms=Math.max(60,frameMs||300);let i=0;const step=()=>{this.sprite.src=tamaPose(seq[i%seq.length]);this._animDirty=true;i++;if(!loop&&i>=seq.length){this._animT=null;return;}this._animT=setTimeout(step,ms);};step();}
  _stopAnimation(){if(this._animT){clearTimeout(this._animT);this._animT=null;}}
  // Repaint the resting pose after an animation dirtied .src (used when the idle
  // loop is torn down, e.g. switching away from the "lively" preset).
  _restoreRestingPose(){if(!this._animDirty)return;const pose=this._pose(this.nook.dataset.state);this.sprite.dataset.pose=pose;this.sprite.src=tamaPose(pose);this._animDirty=false;}
  // ms is a FLOOR, not the actual dwell — every caller below passes a fixed
  // guess (3200 default, up to 6000 for the danger copy), but the message
  // text itself was never a factor, so a long message could get yanked away
  // before it's even read. 50ms/char (~20 chars/sec) covers that on top of
  // whatever floor the caller asked for, and leaves short toasts unchanged.
  say(t,ms=3200){if(!t){this.line.classList.remove("show");this._topToast("");return;}this.line.textContent=t;this.line.classList.add("show");
    const dwell=Math.max(ms,1200+t.length*50);
    clearTimeout(this.toastT);this.toastT=setTimeout(()=>this.line.classList.remove("show"),dwell);
    this._topToast(t,dwell);}
  // The nook (where say() shows its line) sits at the bottom of the sidebar, so
  // any full-screen .scrim modal covers it — an error or result surfaced while
  // a modal is open would otherwise be invisible. When (and ONLY when) a scrim
  // is actually up, mirror the message to a toast pinned top-right ABOVE
  // everything, tinted by the current pose (failure / caution / celebrate). No
  // scrim open => the nook itself is visible, so this stays out of the way.
  //
  // Screen readers (#139): exactly ONE live region speaks each message. With
  // no scrim up that's the nook (role=status). With one up, an aria-modal
  // dialog hides the nook from assistive tech, so the toast (also role=status)
  // takes over and the nook goes aria-live=off until the toast is gone —
  // otherwise a reader that doesn't honour aria-modal would say it twice.
  //
  // Dismissal: the toast belongs to the scrim it was raised over, so closing
  // that scrim — Escape, Cancel, a click outside — takes the toast with it,
  // instead of leaving it floating over the now-visible nook for the rest of
  // its dwell. A MutationObserver on just the open scrims' class attribute,
  // live only while the toast is showing, means no extra key handler.
  _topToast(t,dwell){const el=this.topToast;if(!el)return;
    if(!t||!document.querySelector(".scrim.on")){this._hideTopToast();return;}
    const st=this.nook.dataset.state;
    const kind=(st==="confused"||st==="danger")?" k-warn":st==="warn"?" k-caution":st==="celebrate"?" k-good":"";
    this.nook.setAttribute("aria-live","off");
    el.className="top-toast"+kind;el.textContent=t;el.classList.add("show");
    if(this.topToastObs) this.topToastObs.disconnect();
    this.topToastObs=new MutationObserver(()=>{ if(!document.querySelector(".scrim.on")) this._hideTopToast(); });
    for(const sc of document.querySelectorAll(".scrim.on")) this.topToastObs.observe(sc,{attributes:true,attributeFilter:["class"]});
    clearTimeout(this.topToastT);this.topToastT=setTimeout(()=>this._hideTopToast(),Math.max(2800,dwell||0));}
  _hideTopToast(){const el=this.topToast;if(!el)return;
    clearTimeout(this.topToastT);
    if(this.topToastObs){this.topToastObs.disconnect();this.topToastObs=null;}
    el.classList.remove("show");
    this.nook.setAttribute("aria-live","polite");}
  // "confused", not "warn" — this is a real operation FAILURE (every
  // call site across the app), distinct from mutation.caution's own
  // pre-mutation "warn" pose (which still calls set("warn") directly, not
  // this method).
  warn(t,ms=5000){this.set("confused");this.say(t,ms);}
  // A quick acknowledgement bounce (renamed from wag() — there's no tail on
  // a portrait) for a routine "nothing to do" moment; same remove/reflow/
  // add restart trick the old tail-wag used, so retriggering it before the
  // previous one finishes still replays from the start.
  nod(){if(modelMode||this.reduced)return;this.sprite.classList.remove("nod");void this.sprite.offsetWidth;this.sprite.classList.add("nod");}
  setInteracting(on){this.nook.classList.toggle("is-interacting",on);}
  event(name,p={}){
    tamaBus.emit(name,p);
    switch(name){
      case "fetch.upToDate": case "checkout.clean": this.nod(); return null;
      case "commit.created": Safety.seal(); this._tele(); return null;
      case "snapshot.surfaced":{const b=Safety.seal();this._tele();this.set("hint");this.say(t("snapshot.surfaced",{ref:shortBackup(b.ref)}));return b;}
      case "op.long": this.set("thinking"); this.say(""); this._teleText((p.label||t("legacy.op_working"))+" · 0 / "+(p.total||10000)); return null;
      case "op.progress": this._teleText((p.label||t("legacy.op_working"))+" · "+p.done+" / "+p.total); return null;
      case "op.done": this.set(this.sticky&&this.sticky!=="thinking"?this.sticky:"idle"); this._tele(); return null;
      case "mutation.caution":{const b=Safety.seal();this._tele();this.set("warn");const cnt=p.count?t(p.count===1?"mutation.commit_one":"mutation.commit_many",{n:p.count}):t("mutation.commit_some");this.say(t("mutation.caution",{cnt,ref:shortBackup(b.ref)}),4200);return b;}
      case "mutation.destructive":{const b=Safety.seal();this._tele();this.set("danger");this.say(t("mutation.destructive",{label:p.label||t("mutation.this_label"),ref:shortBackup(b.ref)}),6000);return b;}
      case "mutation.cancel": this.sticky=null; this.set("idle"); this.say(""); return null;
      case "undo.performed":{const s=Safety.seal();this._tele();this.sticky=null;this.set("celebrate");this.say(t("undo.performed",{hash:p.hash||"a1b2c3d",ref:shortBackup(s.ref)}),4200);return s;}
      case "rescue.detached": this.set("rescue"); this.say(t("rescue.detached",{branch:p.branch||"main"}),6000); return null;
      case "rescue.resolved": this.sticky=null; this.set("celebrate"); this.say(t("rescue.resolved",{branch:p.branch||"main"}),3600); return null;
      case "idle": this.sticky=null; this.set("idle"); this.say(""); return null;
      default: return null;
    }
  }
  _teleText(t){this.tele.textContent=t;}
  _tele(){this.tele.textContent="snapshots "+Safety.teleCount()+" · last "+Safety.teleAgo();}
  _teleLoop(){this._tele();setInterval(()=>{if(this.nook.dataset.state!=="thinking")this._tele();},20000);}
}
const Tama=new TamaMascot({nook:$("#nook"),sprite:$("#sprite"),spriteWrap:$("#spriteWrap"),line:$("#toastLine"),tele:$("#telemetry"),topToast:$("#topToast")});

/* The nook cat subtly leans toward your cursor, and naps when you go idle.
   A painted portrait can't move its own pupils the way the old vector cat
   did — this leans/tilts the WHOLE portrait a few px+deg instead, via
   .sprite-wrap's own transform (kept separate from .sprite's own
   continuous breathe/nod animation — see index.html's own comment on why
   those two elements are split). */
Tama.lastMove=performance.now();
const _gazeOn=new Set(["idle","hint","warn","rescue","thinking","confused","curious","syncing"]);
function gaze(mx,my){
  const wrap=$("#spriteWrap"); if(!wrap)return;
  const st=$("#nook").dataset.state;
  if(Tama.reduced||!_gazeOn.has(st)){ wrap.style.transform=""; return; }
  const r=$("#sprite").getBoundingClientRect(); if(!r.width) return;
  const cx=r.left+r.width*0.5, cy=r.top+r.height*0.4;
  let dx=mx-cx, dy=my-cy, d=Math.hypot(dx,dy)||1, mag=Math.min(1,d/220);
  const tx=(dx/d*mag*2.2).toFixed(2), ty=(dy/d*mag*1.6).toFixed(2), rot=(dx/d*mag*1.6).toFixed(2);
  wrap.style.transform="translate("+tx+"px,"+ty+"px) rotate("+rot+"deg)";
}
function onPortraitMove(e){
  Tama.lastMove=performance.now();
  if($("#nook").dataset.state==="sleep") Tama.set("idle");
  gaze(e.clientX,e.clientY);
}
let sleepTimer, glanceTimer;
function syncPortraitMotion(){
  clearInterval(sleepTimer);
  clearTimeout(glanceTimer);
  document.removeEventListener("mousemove",onPortraitMove);
  if(modelMode)return;
  Tama.lastMove=performance.now();
  document.addEventListener("mousemove",onPortraitMove,{passive:true});
  sleepTimer=setInterval(()=>{
    if(Tama.nook.dataset.state==="idle" && performance.now()-Tama.lastMove>13000) Tama.set("sleep");
  },2500);
  scheduleGlance();
}

// A brief automatic "glance" every ~8-14s, independent of real cursor
// movement — without this, a STILL mouse means the corner sits frozen on
// nothing but the idle breathe loop, which reads as static even with a
// live cursor-tilt feature nobody happens to be triggering right now.
// Skipped if the cursor moved recently (real gaze already covers that
// case) or under reduced-motion. setTimeout-chained (not setInterval) so
// each gap is independently randomized, not a fixed repeating period.
function scheduleGlance(){
  glanceTimer=setTimeout(()=>{
    const wrap=$("#spriteWrap"), n=$("#nook");
    if(!modelMode&&wrap&&n&&!Tama.reduced&&_gazeOn.has(n.dataset.state)&&performance.now()-Tama.lastMove>4000){
      wrap.classList.remove("glance"); void wrap.offsetWidth; wrap.classList.add("glance");
    }
    scheduleGlance();
  },8000+Math.random()*6000);
}

// ── PER-54 setters (mid-file export functions, re-exported from bridge.ts) ───
// A subtle periodic pose-glance driver used ONLY by the "lively" preset. It
// fires a short one-shot glance sequence through the animation runner while the
// mascot is genuinely idle (idle state, cursor at rest, not reduced-motion), so
// the corner has a little life without constant motion. Fully torn down by
// stopTamaIdleLoop() (any non-lively preset), which also restores the resting
// pose. Independent of the CSS-transform scheduleGlance() above.
let tamaIdleTimer=null;
function stopTamaIdleLoop(){ if(tamaIdleTimer){ clearInterval(tamaIdleTimer); tamaIdleTimer=null; } Tama._stopAnimation(); Tama._restoreRestingPose(); }
function startTamaIdleLoop(){
  stopTamaIdleLoop();
  if(modelMode||Tama.reduced) return; // reduced-motion: don't schedule an interval that can only ever no-op
  tamaIdleTimer=setInterval(()=>{
    const n=$("#nook");
    if(!n||Tama.reduced||n.dataset.state!=="idle"||Tama._animT!=null) return;
    if(performance.now()-Tama.lastMove<4000) return;
    // idle-pose → thinking → idle-pose: a quick "look around", then settle back.
    Tama.playTamaAnimation([Tama._pose("idle"),"thinking",Tama._pose("idle")],260,false);
  },9000);
}
// bridge.setTamaMotionPreset — "default"|"calm"|"lively". "default" restores
// today's behavior exactly (dwell scale 1, no idle loop). "calm" holds poses a
// bit longer (1.5×) with no idle loop; "lively" shortens holds (0.7×) and adds
// the subtle idle glance loop above. Unknown values fall back to "default".
// Hoisted `export function` (TDZ-safe), re-exported from bridge.ts.
export function setTamaMotionPreset(preset){
  const p=(preset==="calm"||preset==="lively")?preset:"default";
  activeTamaMotionPreset=p;
  if(p==="calm"){ tamaDwellScale=1.5; stopTamaIdleLoop(); }
  else if(p==="lively"){ tamaDwellScale=0.7; startTamaIdleLoop(); }
  else{ tamaDwellScale=1; stopTamaIdleLoop(); }
}
// bridge.setTamaPoseOverrides — a map of FSM-state -> poseKey. Non-string
// values and poseKeys not among the 8 valid ones are ignored; {} clears all
// overrides (back to the built-in POSE map). Repaints the current pose
// immediately so a live change from Settings is visible without waiting for the
// next FSM transition. Hoisted `export function`, re-exported from bridge.ts.
export function setTamaPoseOverrides(overrides){
  const next={};
  if(overrides&&typeof overrides==="object"){
    for(const k in overrides){ const v=overrides[k]; if(typeof v==="string"&&TAMA_POSE_KEYS.has(v)) next[k]=v; }
  }
  activeTamaPoseOverrides=next;
  Tama.repaintCurrentPose();
}

// Hidden Easter egg: click the portrait itself 7 times within 2.5s to open
// Tama Gallery (src/islands/tamagallery) — every pose in one grid, click a
// card to "play" it live right here. Deliberately undiscoverable —
// scoped to just the portrait (not the whole nook, which would fire on
// stray clicks on the toast/telemetry text too), no cursor hint, no menu/
// ⌘K entry anywhere else. Resets on its own after 2.5s of no further
// clicks, so an idle stray double-click can't silently half-arm it.
// The one recorded exception to "everything is keyboard-reachable": see
// docs/guide/keyboard.md, "What isn't on the keyboard" (#143).
(function () {
  let n = 0,
    t = null;
  $("#spriteWrap").addEventListener("click", () => {
    n++;
    clearTimeout(t);
    t = setTimeout(() => {
      n = 0;
    }, 2500);
    if (n >= 7) {
      n = 0;
      tamaGalleryCtrl.show(modelMode);
    }
  });
})();

/* ============================================================
   7) DETAIL PANEL (author/committer split, gpg, diffstat, tree, diff)
   ============================================================ */
function esc(s){return String(s).replace(/[&<>]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;"}[c]));}
const AUTHORS=[{n:"Jiucheng Zang",e:"jiucheng@gitcat.dev"},{n:"Tama",e:"tama@gitcat.dev"},{n:"Rin S.",e:"rin@catnip.io"},{n:"A. Turing",e:"alan@enigma.dev"},{n:"Mao",e:"mao@nyan.cat"}];
// The detail panel itself is now a Svelte island (src/islands/detail) — see
// detailCtrl.select()/commitMeta(). GRAMMARS/highlight stay here: they're
// shared with Resolver.svelte's 3-way diff view via bridge.highlight.
// row is a real 0-indexed row; -2 is the pinned "Uncommitted changes" row's
// OWN sentinel (see selectWorkdir below) and never reaches here directly —
// hitTest()/endPointer route a -2 hit to selectWorkdir() instead. Closes the
// working-tree panel (if it was open) so the two selections stay mutually
// exclusive in the shared #detail slot.
function select(row){ state.selectedRow=row; workdirCtrl.deselect(); detailCtrl.select(row); dirty=true; }
// The pinned row: lives in fixed screen space above the scrolling graph
// (drawWorkdirBand()/hitTest()), consumes no slot in G.N, and swaps #detail
// to the Workdir Svelte island instead of a real commit's detail. -2 is
// distinct from -1 (nothing selected) and any real row (>=0).
function selectWorkdir(){ state.selectedRow=-2; workdirCtrl.select(CUR_REPO); dirty=true; }
// "Uncommitted Changes" (Tools menu / ⌘K / ⌘⇧U) — one keyboard step into a
// gitui-style review session: select the pinned working-tree row, open the
// detail panel's Changes tab, expand the panel if it was collapsed, and ask
// Workdir.svelte to focus the first changed file. That focus then previews
// its diff, and j/k keeps moving through the list with the diff following —
// no mouse clicks on Uncommitted → Changes → a file.
function goToUncommitted(){
  selectWorkdir();
  detailPanelCtrl.select("worktree","changes");
  workdirCtrl.requestFileFocus();
  expandDetailPanel();
  state.scrollTarget=0;
  dirty=true;
}
// Jump to the current commit (HEAD = the current branch's tip). Finds HEAD's row
// across ALL loaded rows (the "head"-kind ref), then hands off to focusRow to
// select it, centre it in the scrollable viewport, and focus the canvas. Warns
// via Tama instead (rather than focusRow) if HEAD isn't among the loaded
// commits (detached/off-screen-only-in-history).
function goToHead(){
  if(!G||!G.N) return;
  let hr=-1;
  for(let r=0;r<G.N;r++){
    const l=(G.allRefs&&G.allRefs[r])||(G.refs&&G.refs[r]?[G.refs[r]]:[]);
    if(l.some&&l.some(x=>x&&x.kind==="head")){ hr=r; break; }
  }
  if(hr<0){ Tama.warn(t("legacy.head_not_located")); return; }
  focusRow(hr);
}
// Select `row`, centre it in the scrollable viewport (below the pinned band —
// see bandH()), and put keyboard focus on the canvas so the arrow keys keep
// working from where you landed. Shared by goToHead and goToOid. Not the only
// copy of this recipe, though: onGraphBatch's pendingReselect restore
// deliberately keeps its own copy instead of calling focusRow (it must not
// steal focus to the canvas after a background reload), and cmdk.svelte.ts's
// own ⌘K jump keeps a third copy with a deliberately different, off-centre
// scroll factor.
function focusRow(row){
  select(row);
  state.scrollTarget=clampScroll(row*layout.rowH-(view.cssH-bandH())/2);
  dirty=true;
  try{cv.focus()}catch(_){}
}
// Jump to a commit by its FULL 40-char oid. Joins on BACKEND.oids (parallel to
// rows), never on rows[].sha — that one is a 7-char short hash, so a full oid
// would never match it, and truncating to compare would collide on a large
// repo and land on the wrong commit. Returns whether a row was found: the
// caller knows which ref it was chasing and owns the "not here" message.
//
// A commit folded into a fold row (focus mode) counts as found: the fold is
// expanded and the commit is selected once the reload delivers it, so callers
// don't report "not loaded". See jumpPlan for why the fold check comes first.
function goToOid(oid){
  if(!oid||!BACKEND||!BACKEND.oids) return false;
  const plan=jumpPlan(oid, o=>BACKEND.oids.indexOf(o), BACKEND.foldIndex);
  if(plan.kind==="missing") return false;
  if(plan.kind==="expand"){ pendingReselect={oid, after:graphRequestSeq}; expandFold(plan.row); return true; }
  focusRow(plan.row);
  return true;
}
// ── Fold rows (focus-pinned mode) — see folds.ts ────────────────────────────
function foldAt(r){ return (BACKEND && BACKEND.rows[r] && BACKEND.rows[r].fold) || null; }
// A fold summary in the detail panel with no row selected describes rows that
// are gone (a reload or repo switch reset the selection and the fold couldn't
// be re-selected). showHero leaves a shown fold alone, so drop it explicitly.
function dropStaleFoldSummary(){ if(state.selectedRow===-1 && detailCtrl.fold) detailCtrl.deselect(); }
function isFoldRow(r){ return !!foldAt(r); }
// Expand fold row `r` in place: add its members to this repo's expanded set and
// do a full reload (graph_fast_refresh never re-lays rows). The backend emits
// the run where the fold was, so members[0] lands on row r again; pendingAnchor
// puts it back at the same screen offset. The current selection is kept by oid
// without re-centering (that would scroll away from the anchor), unless a
// goToOid jump already owns pendingReselect — see expandReselect.
function expandFold(r){
  const info=foldAt(r);
  if(!info||!CUR_REPO) return;
  addExpanded(CUR_REPO, info.members);
  // Only a stream started from here on has the run expanded (see pendingReselect).
  const after=graphRequestSeq;
  pendingAnchor={oid:info.members[0], offset:r*layout.rowH-state.scrollTop, after};
  // Expanding the selected fold (click / Enter / the panel's Expand) hands the
  // selection to the run's newest commit, which lands where the fold was.
  const sel=state.selectedRow;
  pendingReselect=expandReselect(pendingReselect, {row:sel, oid:(sel>=0 && BACKEND.oids[sel]) || null, isFold:sel>=0 && isFoldRow(sel)}, r, info.members[0], after);
  void reloadGraph(true, true);
}
// Collapse all: forget every expanded run in this repo and re-fold.
function collapseAllFolds(){
  if(!CUR_REPO) return;
  clearExpanded(CUR_REPO);
  void reloadGraph(true, true);
}
// Design-mode-only counterpart to goToOid: find a row by ref LABEL instead.
// In plain-browser design mode BACKEND stays null (loadGraph's `else` branch
// builds G from generateGraph instead), so there are no oids to join on at all
// and goToOid above can only ever return false — which made every sidebar ref
// click warn "isn't in the loaded graph" instead of demoing the jump. The
// synthetic graph does carry ref LABELS though (generateGraph's refs/allRefs:
// "main", the BR branch names, the v0.x.y tags, the showcase rows), and several
// of them are exactly what the design-mode sidebar lists, so a label match is
// the only join available here — and it is enough to make the demo work.
//
// The `BACKEND` guard is the point of this function, not an optimisation: with
// a real repo open the oid join is authoritative, and falling back to a label
// there could quietly land on a row whose chip says the right name while the
// ref itself has since moved, masking a genuine "that commit isn't loaded"
// — which is precisely what the sidebar's jump_* messages exist to tell apart.
// Please don't "simplify" the guard away.
//
// Scans allRefs (falling back to the single refs[r]) exactly like goToHead
// above, and hands off to the same focusRow, so a design-mode jump lands and
// scrolls identically to a real one.
//
// FIRST match wins, and that is load-bearing rather than incidental: rows run
// newest-first, so the lowest matching row is the newest commit carrying that
// label — the tip, which is what a sidebar click asks for. It matters because
// generateGraph reuses each BR name up to eight times (`BR[bn%BR.length]`, see
// its `bn<48` loop), so most branch labels genuinely appear on several rows.
//
// Not every demo ref resolves, and that's expected: only some of the sidebar's
// DEMO_* names ("main", "feat/inline-diff", "fix/lane-cull", "origin/main")
// exist as labels in this synthetic graph. The demo tags and most demo remotes
// have no counterpart at all, so clicking those still warns in design mode.
// That is the honest answer — inventing matching rows just to silence it would
// make the preview lie about what a jump does.
function goToRefLabel(label){
  if(!label||BACKEND||!G||!G.N) return false;
  for(let r=0;r<G.N;r++){
    const l=(G.allRefs&&G.allRefs[r])||(G.refs&&G.refs[r]?[G.refs[r]]:[]);
    if(l.some&&l.some(x=>x&&x.label===label)){ focusRow(r); return true; }
  }
  return false;
}
// In-app Help page (#helpScrim / index.html) — opened from ⌘K ▸ Help. Toggles the
// scrim's `.on` class (same show/hide the other scrim modals use); closes on the
// Close button, a click on the backdrop, or Escape.
function openHelpPage(){ const s=$("#helpScrim"); if(s) s.classList.add("on"); }
function closeHelpPage(){ const s=$("#helpScrim"); if(s) s.classList.remove("on"); }
$("#helpCloseBtn")?.addEventListener("click",closeHelpPage);
$("#helpScrim")?.addEventListener("pointerdown",e=>{ if(e.target===e.currentTarget) closeHelpPage(); });
document.addEventListener("keydown",e=>{ if(e.key==="Escape"&&$("#helpScrim")?.classList.contains("on")) closeHelpPage(); });
// Clicking empty canvas space (no commit dot under the pointer) while a
// commit OR the pinned row is selected — brings back Tama's hero card
// instead of leaving the detail panel stuck on the last selection forever.
function deselect(){ if(state.selectedRow===-1) return; state.selectedRow=-1; workdirCtrl.deselect(); detailCtrl.deselect(); dirty=true; }
const GRAMMARS={
  ts:[["com",/\/\/[^\n]*|\/\*[\s\S]*?\*\//y],["str",/`(?:[^`\\]|\\.)*`|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/y],
     ["key",/\b(?:const|let|var|function|return|if|else|for|while|new|class|extends|implements|interface|type|import|export|from|await|async|of|in|typeof|instanceof|null|undefined|true|false|this|void|public|private|readonly|enum)\b/y],
     ["fn",/[A-Za-z_$][\w$]*(?=\s*\()/y],["num",/\b0x[\da-fA-F]+|\b\d+(?:\.\d+)?\b/y],["punc",/[{}()\[\];,.:?=<>+\-*/%&|!~]+/y]],
  generic:[["com",/#[^\n]*|\/\/[^\n]*/y],["str",/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/y],["num",/\b\d+(?:\.\d+)?\b/y],["punc",/[{}()\[\];,.:=<>+\-*/%]+/y]],
};
// Built-in extension -> GRAMMARS key. Plugin-declared extensions (merged in
// by registerPluginLanguages below) extend this, never replace it — a
// plugin cannot un-claim ts/tsx/js/etc.
const EXT_TO_LANG={ts:"ts",tsx:"ts",js:"ts",jsx:"ts",mjs:"ts",cjs:"ts"};
const BUILTIN_GRAMMAR_KEYS=new Set(["ts","generic"]);
// Rebuilt wholesale by registerPluginLanguages() below; starts as a copy of
// the built-ins so resolveLang() works correctly even before the plugin
// registry's first (async) read completes.
let pluginExtToLang={...EXT_TO_LANG};

// (Re)builds GRAMMARS/pluginExtToLang from the CURRENT list of enabled
// plugins' declared `languages` — called by pluginlanguages.svelte.ts's own
// load() after every commands.listPlugins() read (including on install/
// enable/disable/remove, via its reload()). The actual merge logic lives in
// pluginGrammars.ts, split out specifically so it has a real unit test —
// this file has none of its own (a whole vanilla app boots on import; see
// sound.ts's own header for the same "extract the leaf so it's testable"
// reasoning applied to a different piece of this file).
function registerPluginLanguages(languages){
  pluginExtToLang=mergePluginLanguages(GRAMMARS,BUILTIN_GRAMMAR_KEYS,EXT_TO_LANG,languages);
}

// The highlighter's language for `path`'s own extension — see
// resolveLangFromMap's own doc comment (pluginGrammars.ts) for why this
// ignores the backend's own FileChange.lang entirely. Every call site that
// used to pass `f.lang || "generic"` to highlight() now calls this on
// `f.path` instead.
function resolveLang(path){
  return resolveLangFromMap(path,pluginExtToLang);
}
function highlight(src,lang){
  // Cap the line length before tokenising (O(len)) and injecting via {@html}:
  // line COUNT is capped upstream but length is not, so a minified/generated
  // one-line file (a multi-MB single line) would tokenise megabytes and build
  // hundreds of thousands of DOM nodes synchronously — a hard main-thread freeze.
  if(src.length>HIGHLIGHT_MAX) return esc(src.slice(0,HIGHLIGHT_MAX))+'<span class="mut"> … (line truncated)</span>';
  const rules=GRAMMARS[lang]||GRAMMARS.generic;let i=0,out="";
  outer:while(i<src.length){for(const [type,re] of rules){re.lastIndex=i;const m=re.exec(src);
    if(m&&m.index===i){out+=`<span class="tok-${type}">${esc(m[0])}</span>`;i+=m[0].length||1;continue outer;}}
    out+=esc(src[i]);i++;} return out;}

/* ============================================================
   8) BISECT — drawer chrome is now a Svelte island (src/islands/bisectdrawer).
      draw() above reads bisectDrawerCtrl.active()/.skips/.cur directly each
      frame to recolor the candidate range + current-test dot on the canvas.
   ============================================================ */


/* ============================================================
   9) TOP BAR + RIBBON + MODALS wiring
   ============================================================ */

// Shared drag guide-line for the panel splitters: a thin vertical rule that
// follows the cursor while dragging, so ONLY the line moves during the drag —
// the panels (and the graph canvas) don't reflow or re-render. The final width
// is committed to the CSS var once, on release (onUp), which is the single
// reflow that fires the canvas ResizeObserver. Created lazily, reused by both
// handles.
let resizeGuideEl=null;
function resizeGuide(vert){
  if(!resizeGuideEl){ resizeGuideEl=document.createElement("div"); resizeGuideEl.className="resize-guide"; document.body.appendChild(resizeGuideEl); }
  // One element, re-oriented per drag: only one drag can be in flight at a
  // time, so a second element would just be state to keep in sync.
  resizeGuideEl.classList.toggle("horiz",!!vert);
  // ...which is exactly why the OTHER axis's inline inset has to go with it. A
  // vertical drag sets `top` and a horizontal one sets `left`, so a leftover
  // `top` from a bottom-panel drag would make the next sidebar guide start at
  // that Y instead of spanning the window.
  if(vert) resizeGuideEl.style.left=""; else resizeGuideEl.style.top="";
  return resizeGuideEl;
}

// sidebar/detail drag-to-resize. The panel size is NOT live-updated during the
// drag anymore — a guide line (above) tracks the cursor and the size lands in
// the handle's own custom property (`--sidebar-w`, `--detail-w` or — for the
// bottom placement's own handle — `--detail-h`) only on release, so the layout
// reflows + the canvas re-renders exactly once instead of every pointermove.
//
// Collapse (added on top of the original resize-only behavior): dragging
// PAST `min` no longer clamps flat — the panel keeps shrinking, live, down
// to `railW`, so the user gets continuous visual feedback that they're now
// collapsing it rather than just hitting a wall. Releasing decides the
// RESTING state: past the halfway point between `min` and `railW`, it
// snaps fully collapsed (panel content hidden via the `collapsed` class —
// see index.html's own `.sidebar.collapsed`/`.detail.collapsed` rules);
// short of halfway, it snaps back out to `min` instead of resting at some
// in-between width nothing else in this app ever produces. Once collapsed,
// the handle itself — now stretched by CSS to fill the whole (railW-wide)
// panel and showing a chevron — IS the reopen affordance: a plain click
// (tracked via `dragged`, same "did the pointer actually move" signal
// index.html's own hint text promises) restores `lastExpandedSize`, the most
// recent size the panel actually rested at before collapsing.
//
// One panel can have MORE than one handle: #detail has a right-edge one
// (--detail-w) and a bottom-edge one (--detail-h), and which is live depends
// on the placement setting, which can change without a reload. Handles sharing
// a panel are peers (panelHandlePeers below) so that collapsing or expanding
// through any one of them moves all of their sizes together.
const panelHandlePeers=new Map();
function wireResizeHandle(handle,cssVar,min,max,fromFarEdge,railW,axis="x"){
  if(!handle) return;
  const vert=axis==="y";
  const root=document.documentElement;
  const panel=handle.parentElement;
  let start=0,startSize=0,dragged=false,pending=0;
  // Named for a size, not a width: for the bottom placement's handle this same
  // variable holds a HEIGHT.
  let lastExpandedSize=parseFloat(getComputedStyle(root).getPropertyValue(cssVar))||min;
  const collapseAt=(min+railW)/2;
  const peers=panelHandlePeers.get(panel)||[];
  panelHandlePeers.set(panel,peers);
  // What a peer does when SOMEONE ELSE'S handle collapses or expands this
  // panel: move its own custom property to match, to its own remembered size.
  // The tooltip describes THIS handle's own state, so it moves with the
  // collapse rather than only on the handle that initiated it — collapsing via
  // the bottom edge (or ⌘\) used to leave the right handle still offering to
  // "drag to resize" something already collapsed.
  const handleTitle=v=>v?"Click to expand":"Drag to resize — drag past the edge to collapse";
  const me={ applyCollapsed(v){ root.style.setProperty(cssVar,(v?railW:lastExpandedSize)+"px"); handle.title=handleTitle(v); } };
  peers.push(me);
  // `collapsed` is read from the parent's own `.collapsed` class rather than
  // kept as a private variable on this closure: the right-edge and bottom
  // detail handles share the SAME parent (#detail), and a live placement
  // switch can hand control from one handle to the other mid-session
  // (see activePanelHandles()). A private mirror would desync — e.g.
  // collapsing via the bottom handle, then switching to "right" without a
  // reload, would leave the right handle's own `collapsed` stuck `false`
  // while `#detail` (and thus the panel's actual visual state) was still
  // collapsed, making the reopen click/keydown paths below no-ops.
  function isCollapsed(){ return panel.classList.contains("collapsed"); }
  function setCollapsed(v){
    const was=isCollapsed();
    panel.classList.toggle("collapsed",v);
    handle.title=handleTitle(v);
    // The `collapsed` class is shared (see isCollapsed), but each handle owns a
    // DIFFERENT custom property — so flipping only this one's leaves the other
    // axis wherever it was. Collapse #detail in "bottom" (⌘\), switch to
    // "right", expand there: the class clears but --detail-h is still 28px, and
    // switching back gives you an UNcollapsed 28px-tall panel with its content
    // clipped and no chevron left to recover with. So a state change here moves
    // every handle on this panel, each to its own remembered size.
    if(was!==v) for(const p of peers) if(p!==me) p.applyCollapsed(v);
  }
  // The design spec caps a vertical (bottom-panel) drag at 60% of the
  // viewport height on top of the fixed `max`, so a short window can't have
  // its graph row squeezed to nothing — the max-height media queries only
  // change the *default* --detail-h, never this drag ceiling. Resolved fresh
  // on every call (not cached once per drag) so a resize while the drag is
  // in progress is honored too; dragCeiling/clampResize stay pure and
  // unaware of `window` — this is the one spot that reads it.
  function dragMax(){ return vert ? dragCeiling(max, window.innerHeight) : max; }
  function onMove(e){
    const d=(vert?e.clientY:e.clientX)-start;
    if(Math.abs(d)>3) dragged=true;
    pending=clampResize(startSize,d,fromFarEdge,railW,dragMax());
    // Move ONLY the guide line — leave the panel size (the CSS var) alone so
    // nothing reflows/re-renders mid-drag. The guide sits at the clamped cursor
    // position (where the panel edge WILL land): once the size is pinned at
    // railW/max the line stops there instead of running off with the cursor.
    const clampedD=fromFarEdge?(startSize-pending):(pending-startSize);
    const g=resizeGuide(vert);
    if(vert) g.style.top=(start+clampedD)+"px"; else g.style.left=(start+clampedD)+"px";
    g.classList.toggle("will-collapse", pending<min);
  }
  function onUp(){
    document.removeEventListener("pointermove",onMove);
    document.removeEventListener("pointerup",onUp);
    handle.classList.remove("active"); root.classList.remove("resizing","resizing-y");
    // Pass `vert` here too: calling this bare drops the `horiz` class while the
    // line is still fading out, so it snaps from a horizontal bar to a vertical
    // one mid-fade.
    resizeGuide(vert).classList.remove("on","will-collapse"); // hide the guide line
    if(!dragged){
      // A plain click, no drag at all: only meaningful while collapsed
      // (reopen); a click on an already-expanded handle is a no-op, same as
      // today.
      if(isCollapsed()){ setCollapsed(false); root.style.setProperty(cssVar, lastExpandedSize+"px"); }
      return;
    }
    // Commit the size the guide landed on — the ONE reflow of the whole drag.
    // Same resting-state decision as before, now keyed off `pending` (the CSS
    // var was never touched mid-drag) instead of reading it back live.
    if(pending<min){
      if(pending<=collapseAt){ setCollapsed(true); root.style.setProperty(cssVar, railW+"px"); }
      else { setCollapsed(false); root.style.setProperty(cssVar, min+"px"); lastExpandedSize=min; }
    } else {
      setCollapsed(false); root.style.setProperty(cssVar, pending+"px"); lastExpandedSize=pending;
    }
  }
  function beginDrag(startClient){
    start=startClient; dragged=false;
    const box=panel.getBoundingClientRect();
    startSize=parseFloat(getComputedStyle(root).getPropertyValue(cssVar))||(vert?box.height:box.width);
    pending=startSize;
    handle.classList.add("active"); root.classList.add("resizing"); if(vert) root.classList.add("resizing-y");
    // Park the guide line at the current edge and show it — it takes over the
    // visual during the drag while the panels stay put.
    const g=resizeGuide(vert);
    if(vert) g.style.top=startClient+"px"; else g.style.left=startClient+"px";
    g.classList.add("on"); g.classList.remove("will-collapse");
    document.addEventListener("pointermove",onMove);
    document.addEventListener("pointerup",onUp);
  }
  handle.addEventListener("pointerdown",e=>{ e.preventDefault(); beginDrag(vert?e.clientY:e.clientX); });
  // Programmatic collapse/expand, so the focus-mode shortcut (below) and the
  // keyboard path can drive the panel exactly like a drag-past-edge /
  // click-to-reopen would.
  function collapse(){ if(isCollapsed()) return; setCollapsed(true); root.style.setProperty(cssVar, railW+"px"); }
  function expand(){ if(!isCollapsed()) return; setCollapsed(false); root.style.setProperty(cssVar, lastExpandedSize+"px"); }
  function toggle(){ if(isCollapsed()) expand(); else collapse(); }
  // A keyboard size change commits at once — there is no guide line to park,
  // since each step is small — under the same rules a drag ends with.
  function commitSize(px){
    if(px<min){ collapse(); return; }
    setCollapsed(false); root.style.setProperty(cssVar, px+"px"); lastExpandedSize=px;
  }
  // The keyboard equivalent of everything the pointer does here (#136),
  // matching the inner Splitter.svelte's steps:
  //   Enter/Space  toggle collapsed ↔ expanded (it used to only ever expand)
  //   arrows       move the edge 8px (32px with Shift) along this handle's
  //                axis, so the key points where the edge goes — ← widens the
  //                right-hand detail panel, → widens the sidebar. Shrinking
  //                below `min` collapses, like dragging past the edge.
  //   Home         back to the default size (the stylesheet's value, which
  //                its media queries already fit to the window)
  //   End          the largest size a drag could reach
  handle.addEventListener("keydown",e=>{
    const back=vert?"ArrowUp":"ArrowLeft", fwd=vert?"ArrowDown":"ArrowRight";
    if(e.key==="Enter"||e.key===" "){ e.preventDefault(); toggle(); return; }
    if(e.key===back||e.key===fwd){
      e.preventDefault();
      const d=(e.key===fwd?1:-1)*(e.shiftKey?32:8);
      const grows=fromFarEdge?d<0:d>0;
      if(isCollapsed()){ if(grows) expand(); return; }
      const cur=parseFloat(getComputedStyle(root).getPropertyValue(cssVar))||lastExpandedSize;
      commitSize(clampResize(cur,d,fromFarEdge,railW,dragMax()));
      return;
    }
    if(e.key==="Home"){
      e.preventDefault();
      root.style.removeProperty(cssVar);
      commitSize(Math.max(min,parseFloat(getComputedStyle(root).getPropertyValue(cssVar))||min));
      return;
    }
    if(e.key==="End"){ e.preventDefault(); commitSize(dragMax()); }
  });
  return { isCollapsed, collapse, expand, toggle };
}
const sidebarHandle=wireResizeHandle($("#resizeSidebar"),"--sidebar-w",180,480,false,28);
const detailRightHandle=wireResizeHandle($("#resizeDetail"),"--detail-w",240,560,true,28);
const detailBottomHandle=wireResizeHandle($("#resizeDetailBottom"),"--detail-h",180,720,true,28,"y");
// Focus mode collapses the panels flanking the graph. Which detail handle
// that is depends on the placement, and the placement can change without a
// reload — so this is resolved per press rather than baked into a static array.
// Expand the sidebar if it is collapsed. The scoped `f` binding (#148) needs
// it for the same reason the deleted focusRefFilter did: focusing an input
// inside a collapsed panel moves focus somewhere the user cannot see.
function expandSidebar(){ sidebarHandle?.expand?.(); }
// The keymap/palette entry points for one panel at a time (#136) —
// toggleFocusMode below moves both together.
function toggleSidebar(){ sidebarHandle?.toggle?.(); }
function toggleDetailPanel(){
  const bottom=document.documentElement.getAttribute("data-detail-placement")==="bottom";
  (bottom?detailBottomHandle:detailRightHandle)?.toggle?.();
}
// Expand-only counterpart used by goToUncommitted: landing in the Changes tab
// must not collapse a panel the user happened to have open.
function expandDetailPanel(){
  const bottom=document.documentElement.getAttribute("data-detail-placement")==="bottom";
  (bottom?detailBottomHandle:detailRightHandle)?.expand?.();
}
function activePanelHandles(){
  const bottom=document.documentElement.getAttribute("data-detail-placement")==="bottom";
  return [sidebarHandle,bottom?detailBottomHandle:detailRightHandle].filter(Boolean);
}
// Focus mode (⌘\ / Ctrl+\): collapse BOTH side panels to give the graph the full
// width, or restore both when they're already collapsed — a straight toggle
// between "both open" and "both closed". Ignored while typing in a field.
function toggleFocusMode(){
  const hs=activePanelHandles();
  const allCollapsed=hs.length>0 && hs.every(h=>h.isCollapsed());
  hs.forEach(h=> allCollapsed ? h.expand() : h.collapse());
}
// @keymap-owns view.focusMode
document.addEventListener("keydown",e=>{
  if((e.metaKey||e.ctrlKey)&&!e.altKey&&e.code==="Backslash"&&!e.target.closest("input,textarea,[contenteditable=true]")){
    e.preventDefault(); toggleFocusMode();
  }
});
// ⌘⇧U / Ctrl+Shift+U — jump straight to the working tree (the "Uncommitted
// changes" row + panel), same as ⌘K ▸ Uncommitted Changes. Plain ⌘U is taken
// (half-page scroll, see vimnav), hence Shift. Ignored while typing in a field.
// @keymap-owns nav.uncommitted
document.addEventListener("keydown",e=>{
  if((e.metaKey||e.ctrlKey)&&!e.altKey&&e.shiftKey&&e.key.toLowerCase()==="u"&&!e.target.closest("input,textarea,[contenteditable=true]")){
    e.preventDefault(); goToUncommitted();
  }
});
// ⌘⇧H / Ctrl+Shift+H — jump to the current commit (HEAD), centring it. Also the
// #gotoHeadBtn topbar button. Ignored while typing in a field.
// @keymap-owns nav.head
document.addEventListener("keydown",e=>{
  if((e.metaKey||e.ctrlKey)&&!e.altKey&&e.shiftKey&&e.key.toLowerCase()==="h"&&!e.target.closest("input,textarea,[contenteditable=true]")){
    e.preventDefault(); goToHead();
  }
});
$("#gotoHeadBtn")?.addEventListener("click",goToHead);
// Remote sync: ⌘⇧D fetch (Download), ⌘⇧L pull, ⌘⇧P push — the topbar buttons'
// keyboard twins. Each op guards on CUR_REPO / busy itself, so these just
// invoke it. Ignored while typing in a field.
// @keymap-owns remote.fetch remote.pull remote.push
document.addEventListener("keydown",e=>{
  if(!(e.metaKey||e.ctrlKey)||e.altKey||!e.shiftKey) return;
  if(e.target.closest("input,textarea,[contenteditable=true]")) return;
  const k=e.key.toLowerCase();
  if(k==="d"){ e.preventDefault(); doFetch(); }
  else if(k==="l"){ e.preventDefault(); doPull(); }
  else if(k==="p"){ e.preventDefault(); doPush(); }
});

// theme
const winterSnow=installWinterSnow();
// Boot applies the persisted theme once (bottom of this file) — restoring a
// saved winter is not "turning winter on", so the Tama notice is gated on
// themeReady, set by applyThemeMode after that first call. Every later entry
// into winter (Settings select via bridge, #themeBtn) notices exactly once.
let themeReady=false;
function applyTheme(name){
  const prev=document.documentElement.getAttribute("data-theme");
  if(name==="winter") rememberTheme(loadSettings().themeMode);
  document.documentElement.setAttribute("data-theme",name); readTheme(); saveSettings({themeMode:name}); winterSnow.setEnabled(name==="winter");
  if((prev==="winter")!==(name==="winter")) dressTama();
  if(name==="winter"){
    // However winter was switched on, this season's invitation is answered.
    answerInvite(); showWinterInvite(false);
    if(themeReady && prev!=="winter"){ Tama.set("celebrate"); Tama.say(t("legacy.winter_on"),3600); }
  }
}
// "system" removes the explicit override entirely, letting index.html's own
// `@media(prefers-color-scheme:dark)` rule decide — see settings.svelte.ts's
// header doc for why this (and applyTheme above) persist via localStorage
// rather than a new Rust settings file.
function applyThemeMode(mode){
  if(mode==="system"){ const was=isWinter(); document.documentElement.removeAttribute("data-theme"); readTheme(); saveSettings({themeMode:"system"}); winterSnow.setEnabled(false); if(was) dressTama(); }
  else applyTheme(mode);
  themeReady=true;
}
// ── The Christmas invitation (see season.ts for the dates) ──────────────────
// Tama asks once per season, from a bubble above her nook, and never switches
// the theme by herself. The bubble sits below modal scrims and waits.
function showWinterInvite(on){ $("#winterInvite").hidden=!on; }
$("#winterYes").addEventListener("click",()=>applyThemeMode("winter"));
$("#winterNo").addEventListener("click",()=>{ answerInvite(); showWinterInvite(false); });
// Re-checked on focus and hourly: GitCat can stay open across either end of the
// season. loadSettings() already maps an expired winter to the previous theme.
function checkSeason(){
  if(!christmasSeason() && isWinter()) applyThemeMode(loadSettings().themeMode);
  showWinterInvite(shouldInvite() && !isWinter() && !document.body.classList.contains("tama-off") && !document.body.classList.contains("diff-only"));
}
// The detail panel's edge, as one attribute on the document root — the same
// route applyTheme uses, so the shell's layout stays entirely in CSS (see
// index.html's two .app grid definitions) rather than being computed here.
// Called live by settings.svelte.ts's setDetailPanelPlacement, and once at
// boot from the persisted value.
function applyDetailPlacement(v){
  document.documentElement.setAttribute("data-detail-placement", v==="bottom"?"bottom":"right");
}
// Whether the canvas draws EVERY ref chip on a commit row (multiple tags
// included) or just the first one (this app's original, still-default
// behavior) — read once per draw() call (a cached flag, not loadSettings()
// itself: draw() runs every animation frame, and loadSettings() does a
// localStorage read + JSON.parse per call, wasteful in a hot per-frame loop).
// settings.svelte.ts's setShowAllCommitTags calls this live, exactly like
// applyThemeMode above; boot seeds it from the persisted value below.
let showAllTags=false;
function setGraphShowAllTags(v){ showAllTags=v; dirty=true; }
// Global "label priority" preference (settings.svelte.ts's graphLabelPriority).
// The backend hands refs tag-first; with showAllTags off (the one-visible-chip
// cap is driven by that setting, not by how much width a layout happens to
// have), that means the tag wins the one shown slot. `graphTagsFirst=false`
// ("Branches first") promotes the checked-out branch / local branches ahead of
// tags instead. Seeded on boot, updated live by the setter — same idiom as
// setGraphShowAllTags above.
let graphTagsFirst=true;
function setGraphLabelPriority(v){ graphTagsFirst=(v!=="branch"); dirty=true; }
// Where ref labels live (settings.svelte.ts's graphLabelLayout): inline before
// the subject (the default), or the resizable left column. Inline
// simply forces branchColW to 0 — the layout the narrow-window collapse below
// already produces — so every downstream consumer (laneX, dividers, gutter vs
// inline chips) follows from that one width with no second flag to consult.
let graphLabelInline=true;
function setGraphLabelLayout(v){ graphLabelInline=(v!=="column"); recomputeLayout(); dirty=true; }
// Per-commit ref rotation for the "+N" overflow chip: sha -> how many places the
// row's ref list has been spun left (see cycleRefs / drawGutterChips). Keyed by
// sha so it survives a streaming re-layout; cleared when a fresh graph loads.
// `refRotEpoch` bumps on every cycle and folds into bufferKeyNow() so a click
// forces a FULL redraw instead of blitting stale pixels. `overflowHit` records
// each visible row's "+N" chip x-span (CSS px, scroll-independent) for click
// hit-testing — rebuilt per row as it renders.
const refRot=new Map();
let refRotEpoch=0;
const overflowHit=new Map();
function rowSha(row){ return (BACKEND&&BACKEND.rows[row]&&BACKEND.rows[row].sha)||("r"+row); }
// This row's refs exactly as the backend delivered them (no priority sort, no
// rotation): the FULL list when available (allRefs), else the single primary
// ref (refs[row]) wrapped in an array, else []. Kept separate from
// displayChipsFor below so that three-branch fallback stays one named thing —
// every ref consumer now goes through displayChipsFor, and nothing else should
// reach for raw backend order (hover and right-click disagreed when one did).
function rowRefsOf(row){
  return (G&&G.allRefs&&G.allRefs[row])||(G&&G.refs&&G.refs[row]?[G.refs[row]]:[]);
}
// The row's DISPLAY chips. The pipeline itself (sort -> merge -> rotate, and
// why that order) lives in reforder.ts::displayChips, where it's unit-tested;
// this only supplies the three per-row inputs. It stays the single source of
// truth for "what's currently shown": labelAt derives its tooltip list from
// this (never a separately-rotated raw ref list), so the bolded "current" ref
// always matches the chip actually on screen mid-"+N"-cycle.
function displayChipsFor(row){
  return displayChips(rowRefsOf(row), graphTagsFirst, refRot.get(rowSha(row))||0);
}
// Spin this row's labels one place left, bringing the next hidden ref to the
// front — the "+N" chip's click action. No-op with fewer than two refs.
function cycleRefs(row){
  const n=displayChipsFor(row).length;
  if(n<2) return;
  const k=rowSha(row);
  refRot.set(k,((refRot.get(k)||0)+1)%n);
  refRotEpoch++; bufferValid=false; dirty=true;
}
// Chip colour per ref kind — at HEAD this colours only the hover tooltip's
// per-ref kind dots (showLabelTip). paintChip reaches it only through its
// `rowColor || refKindColor(kind)` fallback, which both real call sites never
// hit (they always pass a lane colour); paintPlus (the "+N" pill) doesn't call
// it at all, it's a fixed muted colour regardless of kind.
function refKindColor(kind){ return kind==="branch"?LANE_COLORS[0]:kind==="tag"?(theme.accent2||"#7FB6A6"):kind==="remote"?theme.muted:theme.accent; }
function refKindLabel(kind){ return kind==="head"?"current":kind==="remote"?"remote":kind==="tag"?"tag":"branch"; }
// "Serious work" mode (settings.svelte.ts's tamaEnabled) — toggles a single
// CSS class (see index.html's own `.tama-off` rule) that hides every
// DECORATIVE Tama portrait (the nook's animated sprite, the Detail
// empty-state hero image, every modal header's small portrait, the undo
// "cheer" popover's image), while deliberately leaving `.toast-line`/
// `.telemetry` alone — those are the app's ONLY inline status/error-message
// surface (there's no separate toast system), so this must never silently
// remove a message like "Open a repository first" along with the character.
// A pure CSS toggle rather than touching every Tama.say()/warn()/event()
// call site (500+ across the codebase, per an earlier audit) means this
// setting needs zero wiring beyond this one function and one CSS rule.
function setTamaEnabled(v){ document.body.classList.toggle("tama-off",!v); checkSeason(); }
$("#themeBtn").addEventListener("click",()=>{
  const cur=document.documentElement.getAttribute("data-theme")||(matchMedia("(prefers-color-scheme:dark)").matches?"dark":"light");
  // Winter exits to whichever theme it replaced; re-entering it is via
  // Settings ▸ Appearance.
  if(cur==="winter") applyThemeMode(themeBeforeWinter());
  else applyTheme(cur==="dark"?"light":"dark");
});
// painted-Tama celebration popover
let cheerT=null;
function cheer(msg,img: string|null=null){ $("#tamaCheerTxt").innerHTML=msg; $("#tamaCheerImg").src=img||tamaPose("happy"); const c=$("#tamaCheer"); c.classList.add("show");
  clearTimeout(cheerT); cheerT=setTimeout(()=>c.classList.remove("show"),3600); }
// global undo (undo-is-itself-undoable)
async function globalUndo(){
  if(!IN_TAURI){ Tama.event("undo.performed",{hash:hhex(1)}); pulseTick(0);
    cheer(t("legacy.cheer_rewound"),tamaPose("confident")); return; }
  if(!CUR_REPO){ Tama.warn(t("legacy.undo_no_repo")); return; }
  // Bug-B fix: right after a successful stash apply/pop, the working tree is
  // dirty in a way the generic undo_last can never rewind — nothing at the
  // ref level moved (see stash_undo_apply's doc comment, workdir.rs), so
  // undo_last would either no-op or restore the WRONG thing. workdirCtrl
  // tracks exactly this (pendingStashUndo, invalidated by any other
  // stage/unstage/discard/commit/stash action since — see workdir.svelte.ts's
  // file-header comment) and undoKind() is the pure read of it; check it
  // BEFORE the Safety.snaps guard below, since that guard is about the
  // ref-snapshot list undo_last relies on and has nothing to do with whether
  // there's a stash apply/pop to undo.
  const useStashUndo=workdirCtrl.undoKind()==="stash";
  // #undoBtn is disabled whenever Safety.snaps is empty (see updateBadge()),
  // but ⌘Z bypasses a disabled button entirely — mirror the same check here
  // so the shortcut doesn't round-trip to the backend for a guaranteed no-op.
  // Skipped entirely for the stash-undo path: stash_undo_apply takes its own
  // safety snapshot and needs no prior ref snapshot to already exist.
  if(!useStashUndo&&!Safety.snaps.length){ Tama.warn(t("legacy.undo_no_snapshots")); return; }
  if(undoBusy) return; undoBusy=true;
  // #undoBtn's disabled state was previously driven ONLY by Safety.updateBadge()
  // (zero-snapshot check) — undoBusy guarded re-entrancy in code but gave zero
  // visible feedback (not even Tama's corner mascot) for however long undo_last
  // + the follow-up reloadGraph took.
  const btn=$("#undoBtn"), labelEl=btn.querySelector("span"), label=labelEl.innerHTML;
  btn.disabled=true; labelEl.innerHTML='<span class="spinner"></span> Undoing…';
  Tama.set("thinking");
  try{
    // Typed client (commands.stashUndoApply) for the new branch per the fix
    // design; the pre-existing undo_last branch is untouched (still the raw
    // tinvoke() call) — every other operation's Undo behavior stays exactly
    // as it was.
    const res=useStashUndo?await commands.stashUndoApply(CUR_REPO):await tinvoke("undo_last",{path:CUR_REPO});
    if(useStashUndo) workdirCtrl.pendingStashUndo=false; // consumed regardless of outcome — see doc comment above
    if(res&&res.ok){
      // stash_undo_apply never moves HEAD/branches (see its doc comment) —
      // reloading the commit graph would be a no-op for it, so refresh the
      // workdir panel's own status/stash list instead, same as
      // applyOrPopStash's own success path does.
      if(useStashUndo){ await workdirCtrl.refreshStatus(CUR_REPO); await workdirCtrl.refreshStashes(CUR_REPO); }
      else await reloadGraph(true);
      const to=(res.restoredTo||"").slice(0,7);
      Tama.event("undo.performed",{hash:to||hhex(1)}); pulseTick(0);
      cheer(t("legacy.cheer_rewound"),tamaPose("confident"));
    } else if(shouldOfferStashUndo(res,useStashUndo)){
      // Undo refused because the working tree is dirty (its reset --hard would
      // DISCARD those changes — see safety.rs's undo()). Offer to keep them:
      // stash → undo → pop (undo_last_stashing).
      // Decided on res.reason ("dirty_worktree"), never the localized
      // message text — see undoflow.ts.
      //
      // Uses the app's own Tama-styled confirm (tamaConfirmCtrl.ask), NOT an
      // OS-native dialog. History: this was a synchronous window.confirm() that
      // could silently return false in the release WKWebView (making Undo do
      // nothing); then the native plugin dialog; now the in-app Tama dialog —
      // reliable, on-brand, and always gives feedback on the cancel branch below.
      const proceed=await tamaConfirmCtrl.ask({title:t("legacy.undo_stash_title"),message:t("legacy.undo_stash_message"),confirmLabel:t("legacy.undo_stash_confirm"),cancelLabel:t("legacy.undo_stash_cancel"),kind:"warning"});
      if(proceed){
        const r2=await tinvoke("undo_last_stashing",{path:CUR_REPO});
        if(r2&&r2.ok){
          await reloadGraph(true);
          await workdirCtrl.refreshStatus(CUR_REPO); await workdirCtrl.refreshStashes(CUR_REPO);
          const to=(r2.restoredTo||"").slice(0,7);
          Tama.event("undo.performed",{hash:to||hhex(1)}); pulseTick(0);
          cheer(t("legacy.cheer_rewound_kept"),tamaPose("confident"));
          if(r2.message) Tama.say(be(r2.message),4600);
        } else { Tama.warn(be(r2&&r2.message)||t("legacy.undo_stash_failed")); }
      } else { Tama.say(t("legacy.undo_cancelled"),3200); }
    } else { Tama.warn(be(res&&res.message)||t("legacy.undo_nothing")); }
  }catch(e){ Tama.warn(t("legacy.undo_failed",{error:e})); console.error(e); }
  finally{ undoBusy=false; labelEl.innerHTML=label; Safety.updateBadge(); }
}
$("#undoBtn").addEventListener("click",globalUndo);
// ⌘Z / Ctrl+Z — global undo. The modifier test is EXACT, not "at least
// Cmd/Ctrl": ⌘⇧Z means Redo in every other desktop app and ⌥⌘Z means undo
// nowhere, so neither may reach globalUndo() — both did until now.
//
// Matched on the GLYPH (e.key), not the physical position. e.code "KeyZ" is the
// bottom-left letter key of a US keyboard, which prints "w" on AZERTY and "y"
// on QWERTZ — so an e.code match would undo when a French user pressed the key
// labelled W (stealing their ⌘W / Close Window, which the File menu binds via
// Tauri's predefined item) and do nothing at all on the key labelled Z. Same
// reasoning the zoom handler above spells out for "+": only the glyph travels.
// The ⌘\ handler below stays on e.code deliberately — punctuation is where
// position IS the portable thing.
//
// ⌘⇧Z is claimed here rather than left unbound: an unclaimed chord is how the
// loose match crept back in, and a user pressing it deserves to be told Redo
// doesn't exist yet instead of silently undoing a second time.
// @keymap-owns edit.undo edit.redoUnsupported
document.addEventListener("keydown",e=>{
  if(!(e.metaKey||e.ctrlKey)||e.altKey||e.key.toLowerCase()!=="z") return;
  if(e.target.closest("input,textarea,[contenteditable=true]")) return;
  e.preventDefault();
  if(e.shiftKey){ Tama.say(t("legacy.redo_unsupported"),3200); return; }
  globalUndo();
});

// remote sync: fetch / pull (ff-only) / push — one shared busy flag so an
// in-flight network op can't overlap with another (see src-tauri/src/git_remote.rs
// for why fetch/push never snapshot but pull does).
let syncBusy=false;
// All three buttons dim while ANY one is in flight (they share syncBusy) —
// only the one actually clicked gets the spinner + verb-label swap.
// The running op's own button stays clickable: it brings back the progress
// modal if it was hidden (see syncBusyClick). The other two are disabled.
function setSyncButtonsBusy(activeId,busyLabel){
  ["fetchBtn","pullBtn","pullMenuBtn","pushBtn","pushMenuBtn"].forEach(id=>{
    const b=$("#"+id); if(!b) return;
    if(id===activeId){
      b.dataset.label=b.innerHTML; b.innerHTML='<span class="spinner"></span> '+busyLabel;
      b.dataset.busy=b.title; b.title=t("syncprogress.show_progress");
    } else b.disabled=true;
  });
}
function clearSyncButtonsBusy(){
  ["fetchBtn","pullBtn","pullMenuBtn","pushBtn","pushMenuBtn"].forEach(id=>{
    const b=$("#"+id); if(!b) return;
    b.disabled=false;
    if(b.dataset.label){ b.innerHTML=b.dataset.label; delete b.dataset.label; }
    if(b.dataset.busy!==undefined){ b.title=b.dataset.busy; delete b.dataset.busy; }
  });
}
// A click on the busy button (or its shortcut) while an op runs: show its
// hidden progress modal again rather than start a second op.
function syncBusyClick(){ void syncProgressCtrl.reopen(); }
// Design mode (no backend): the same progress modal, fed canned output by
// beginDemo, so Cancel and the stalled banner can be seen in a browser too.
async function demoSync(btnId,busyLabel,phase,onOk){
  if(syncBusy){ syncBusyClick(); return; } syncBusy=true;
  setSyncButtonsBusy(btnId,busyLabel);
  try{
    const r=await syncProgressCtrl.beginDemo(busyLabel,phase);
    if(r.ok) onOk();
    else if(r.cancelled){ Tama.event("mutation.cancel"); Tama.say(syncProgressCtrl.cancelNote,5000); }
  }finally{ syncBusy=false; clearSyncButtonsBusy(); }
}
// A cancelled op (#133) is the user's choice, not a failure: no warn — Tama
// just relays what the backend cleaned up (and, for pull, that Undo restores
// the pre-pull snapshot).
// Shared with the islands (via bridge) for every other cancellable op.
export function relayCancelled(message){ Tama.event("mutation.cancel"); Tama.say(be(message),5000); }
function syncCancelled(res){ relayCancelled(res.message); }
async function doFetch(){
  if(!IN_TAURI){ await demoSync("fetchBtn",t("topbar.fetching"),"fetch",()=>{ Tama.set("hint"); Tama.say(t("legacy.fetched_demo"),3200); }); return; }
  if(!CUR_REPO){ Tama.warn(t("legacy.open_repo_first")); return; }
  if(syncBusy){ syncBusyClick(); return; } syncBusy=true;
  setSyncButtonsBusy("fetchBtn",t("topbar.fetching"));
  Tama.set("syncing"); Tama.say(t("legacy.fetching"));
  // Open the live-progress modal and start listening BEFORE invoking, so the
  // first "remote: Counting objects…" segment (and the job-started event that
  // gives the modal its Cancel target) isn't missed. fetch_stream is the
  // streaming twin of fetch (same result); the ambient auto-fetch timer and the
  // pull-with-strategy flows still use the silent, non-modal `fetch`.
  const repo=CUR_REPO;
  await syncProgressCtrl.begin(t("topbar.fetching"),"fetch",repo);
  try{
    const res=await tinvoke("fetch_stream",{path:repo,remote:null});
    syncProgressCtrl.settle(!!(res&&res.ok),be(res&&res.message)||"",!!(res&&res.cancelled));
    if(res&&res.ok){ await sidebarCtrl.refresh(repo); Tama.set("hint"); Tama.say(be(res.message)||t("legacy.fetched"),3200); }
    else if(res&&res.cancelled){ await sidebarCtrl.refresh(repo); syncCancelled(res); }
    else Tama.warn(be(res&&res.message)||t("legacy.fetch_failed"));
  }catch(e){ syncProgressCtrl.settle(false,be(String(e))); Tama.warn(t("legacy.fetch_failed_reason",{error:e})); console.error(e); }
  finally{ syncBusy=false; clearSyncButtonsBusy(); }
}
async function doPull(){
  if(!IN_TAURI){ await demoSync("pullBtn",t("topbar.pulling"),"pull",()=>{ Tama.set("celebrate"); Tama.say(t("legacy.pulled_demo"),3200); cheer(t("legacy.cheer_pulled_demo"),tamaPose("happy")); }); return; }
  if(!CUR_REPO){ Tama.warn(t("legacy.open_repo_first")); return; }
  if(syncBusy){ syncBusyClick(); return; } syncBusy=true;
  setSyncButtonsBusy("pullBtn",t("topbar.pulling"));
  Tama.set("syncing"); Tama.say(t("legacy.pulling"));
  const repo=CUR_REPO;
  await syncProgressCtrl.begin(t("topbar.pulling"),"pull",repo);
  try{
    const res=await tinvoke("pull_stream",{path:repo});
    syncProgressCtrl.settle(!!(res&&res.ok),be(res&&res.message)||"",!!(res&&res.cancelled));
    if(res&&res.ok){ await reloadGraph(true); Tama.set("celebrate"); Tama.say(be(res.message)||t("legacy.pulled"),3200); cheer(be(res.message)||t("legacy.pulled"),tamaPose("happy")); }
    // A cancel can land mid-merge; reload so the graph shows whatever state
    // the cleanup left (normally exactly the pre-pull one).
    else if(res&&res.cancelled){ await reloadGraph(true); syncCancelled(res); }
    else Tama.warn(be(res&&res.message)||t("legacy.pull_failed"));
  }catch(e){ syncProgressCtrl.settle(false,be(String(e))); Tama.warn(t("legacy.pull_failed_reason",{error:e})); console.error(e); }
  finally{ syncBusy=false; clearSyncButtonsBusy(); }
}
async function doPullFrom(remote,branch){
  const source=`${remote}/${branch}`;
  if(!IN_TAURI){ await demoSync("pullBtn",t("topbar.pulling_from",{source}),"pull",()=>{ Tama.set("celebrate"); Tama.say(t("legacy.pulled_from_demo",{source}),3200); cheer(t("legacy.cheer_pulled_from_demo",{source}),tamaPose("happy")); }); return; }
  if(!CUR_REPO){ Tama.warn(t("legacy.open_repo_first")); return; }
  if(syncBusy){ syncBusyClick(); return; } syncBusy=true;
  setSyncButtonsBusy("pullBtn",t("topbar.pulling"));
  Tama.set("syncing"); Tama.say(t("legacy.pulling_from",{source}));
  const repo=CUR_REPO;
  await syncProgressCtrl.begin(t("topbar.pulling_from",{source}),"pull",repo);
  try{
    const res=await tinvoke("pull_from_stream",{path:repo,remote,branch});
    syncProgressCtrl.settle(!!(res&&res.ok),be(res&&res.message)||"",!!(res&&res.cancelled));
    if(res&&res.ok){ await reloadGraph(true); Tama.set("celebrate"); Tama.say(be(res.message)||t("legacy.pulled"),3200); cheer(be(res.message)||t("legacy.pulled"),tamaPose("happy")); }
    else if(res&&res.cancelled){ await reloadGraph(true); syncCancelled(res); }
    else Tama.warn(be(res&&res.message)||t("legacy.pull_failed"));
  }catch(e){ syncProgressCtrl.settle(false,be(String(e))); Tama.warn(t("legacy.pull_failed_reason",{error:e})); console.error(e); }
  finally{ syncBusy=false; clearSyncButtonsBusy(); }
}
async function doPush(){
  if(!IN_TAURI){ await demoSync("pushBtn",t("topbar.pushing"),"push",()=>{ Tama.set("celebrate"); Tama.say(t("legacy.pushed_demo"),3200); cheer(t("legacy.cheer_pushed_demo"),tamaPose("happy")); }); return; }
  if(!CUR_REPO){ Tama.warn(t("legacy.open_repo_first")); return; }
  if(syncBusy){ syncBusyClick(); return; } syncBusy=true;
  setSyncButtonsBusy("pushBtn",t("topbar.pushing"));
  Tama.set("syncing"); Tama.say(t("legacy.pushing"));
  const repo=CUR_REPO;
  await syncProgressCtrl.begin(t("topbar.pushing"),"push",repo);
  try{
    const res=await tinvoke("push_stream",{path:repo});
    syncProgressCtrl.settle(!!(res&&res.ok),be(res&&res.message)||"",!!(res&&res.cancelled));
    // reloadGraph (not just sidebarCtrl.refresh) so the graph's origin/* ref
    // label moves forward and the branch pill's ahead/behind resets — a push
    // moves the remote-tracking ref but not local HEAD, so nothing else picks
    // it up. reloadGraph's tail refreshes the sidebar too (and the incremental
    // path keeps this cheap — no commits changed). Also after a cancel: the
    // remote may have taken the push anyway.
    if(res&&res.ok){ await reloadGraph(true); Tama.set("celebrate"); Tama.say(be(res.message)||t("legacy.pushed"),3200); cheer(be(res.message)||t("legacy.pushed"),tamaPose("happy")); }
    else if(res&&res.cancelled){ await reloadGraph(true); syncCancelled(res); }
    else Tama.warn(be(res&&res.message)||t("legacy.push_failed"));
  }catch(e){ syncProgressCtrl.settle(false,be(String(e))); Tama.warn(t("legacy.push_failed_reason",{error:e})); console.error(e); }
  finally{ syncBusy=false; clearSyncButtonsBusy(); }
}
async function doPushTo(remote,remoteBranch){
  const branch=sidebarCtrl.head;
  if(!branch){ Tama.warn(t("legacy.push_detached")); return; }
  const target=remoteBranch && remoteBranch!==branch ? `${remote}/${remoteBranch}` : `${remote}/${branch}`;
  if(!IN_TAURI){ await demoSync("pushBtn",t("topbar.pushing_to",{target}),"push",()=>{ Tama.set("celebrate"); Tama.say(t("legacy.pushed_to_demo",{target}),3200); cheer(t("legacy.cheer_pushed_to_demo",{target}),tamaPose("happy")); }); return; }
  if(!CUR_REPO){ Tama.warn(t("legacy.open_repo_first")); return; }
  if(syncBusy){ syncBusyClick(); return; } syncBusy=true;
  setSyncButtonsBusy("pushBtn",t("topbar.pushing"));
  Tama.set("syncing"); Tama.say(t("legacy.pushing_to",{target}));
  const repo=CUR_REPO;
  await syncProgressCtrl.begin(t("topbar.pushing_to",{target}),"push",repo);
  try{
    const res=await tinvoke("push_branch_stream",{path:repo,branch,remote,remoteBranch});
    syncProgressCtrl.settle(!!(res&&res.ok),be(res&&res.message)||"",!!(res&&res.cancelled));
    if(res&&res.ok){ await reloadGraph(true); Tama.set("celebrate"); Tama.say(be(res.message)||t("legacy.pushed"),3200); cheer(be(res.message)||t("legacy.pushed"),tamaPose("happy")); }
    else if(res&&res.cancelled){ await reloadGraph(true); syncCancelled(res); }
    else Tama.warn(be(res&&res.message)||t("legacy.push_failed"));
  }catch(e){ syncProgressCtrl.settle(false,be(String(e))); Tama.warn(t("legacy.push_failed_reason",{error:e})); console.error(e); }
  finally{ syncBusy=false; clearSyncButtonsBusy(); }
}
$("#fetchBtn").addEventListener("click",doFetch);
$("#pullBtn").addEventListener("click",doPull);
$("#pushBtn").addEventListener("click",doPush);

// filter-repo danger gate
let dangerCtx=null;
function armDanger(ctx){
  dangerCtx=ctx;
  $("#dangerTitle").textContent=ctx.title;
  $("#dangerDesc").textContent=ctx.desc;
  const st=$("#dangerSteps"); if(st) st.style.display=ctx.steps===false?"none":"";
  const lose=$("#dangerLose"); lose.innerHTML=ctx.lose||""; lose.style.display=ctx.lose?"":"none";
  const note=$("#dangerNote"); note.innerHTML=ctx.note||""; note.style.display=ctx.note?"":"none";
  // Confirm-to-arm label, rebuilt each open so the noun/verb can be tailored
  // per caller — `ctx.typeNoun`/`ctx.typeVerb` default to the original
  // "Type the branch name X to arm the rewrite:" wording (so every existing
  // caller is unchanged), while reset overrides them ("short SHA … to confirm
  // the reset"). The name goes in via textContent (never innerHTML) so a
  // ref/sha can't inject markup, and #dangerTypeName is recreated every time so
  // it's always present.
  // `ctx.phrase` is what the user must actually type, defaulting to ctx.name so
  // every existing caller is unchanged. It exists because delete-branch,
  // reset-to-upstream and force-push all arm this same gate with the branch
  // name — three different verbs behind one passphrase, so typing it proves
  // nothing about WHICH one you meant. Callers can now demand "<verb> <name>".
  const phrase=ctx.phrase||ctx.name;
  const typeLabel=$("#dangerTypeLabel");
  typeLabel.textContent=t("filterrepo.danger_type_prefix",{noun:ctx.typeNoun||t("filterrepo.danger_type_noun")});
  const tn=document.createElement("b"); tn.className="mono"; tn.id="dangerTypeName"; tn.textContent=phrase;
  typeLabel.appendChild(tn);
  typeLabel.appendChild(document.createTextNode(t("filterrepo.danger_type_suffix",{verb:ctx.typeVerb||t("filterrepo.danger_type_verb")})));
  const inp=$("#confirmInput"); inp.placeholder=phrase; inp.value="";
  $("#dangerGo").textContent=ctx.confirmLabel||t("filterrepo.danger_confirm"); $("#dangerGo").disabled=true;
  openScrim("#dangerScrim"); setTimeout(()=>inp.focus(),30);
}
function disarmDanger(){ closeScrim("#dangerScrim"); const ci=$("#confirmInput"); if(ci) ci.value=""; const gg=$("#dangerGo"); if(gg) gg.disabled=true; dangerCtx=null; }
$("#confirmInput").addEventListener("input",e=>{ const want=dangerCtx?(dangerCtx.phrase||dangerCtx.name):"main"; $("#dangerGo").disabled=e.target.value.trim()!==want; });
$("#dangerCancel").addEventListener("click",()=>{ disarmDanger(); Tama.event("mutation.cancel"); });
let dangerBusy=false;
$("#dangerGo").addEventListener("click",async ()=>{
  if(dangerBusy) return;
  const ctx=dangerCtx;
  if(!ctx||!ctx.onConfirm) { disarmDanger(); return; }
  dangerBusy=true;
  const go=$("#dangerGo"), cancel=$("#dangerCancel"), inp=$("#confirmInput");
  const label=go.textContent;
  go.disabled=true; go.innerHTML='<span class="spinner"></span> '+t("filterrepo.danger_working");
  cancel.disabled=true; if(inp) inp.disabled=true;
  try{ await ctx.onConfirm(); }
  finally{
    dangerBusy=false;
    go.textContent=label; cancel.disabled=false; if(inp) inp.disabled=false;
    disarmDanger();
  }
});
function openScrim(sel){$(sel).classList.add("on");}
function closeScrim(sel){$(sel).classList.remove("on");}
document.addEventListener("keydown",e=>{ if(e.key==="Escape"){ disarmDanger(); } });
// perf controls
$("#rowsSel").addEventListener("change",e=>loadGraph(+e.target.value));
$("#stressBtn").addEventListener("click",e=>{state.stress=!state.stress;e.target.innerHTML=state.stress?"&#9646;&#9646; stress":"&#9654; stress";});
// dev-only perf HUD (fps/ms readout, demo row-count picker, stress test) —
// meaningless in a real production build against a real repo, so hide it
// there; the cherry-pick record-origin toggle stays visible always (a real
// per-session preference, not a debug tool). Zoom buttons used to be a
// third item here too — removed outright (⌘/ctrl+wheel and +/- already
// zoom, see zoomAt()'s own call sites below), not just hidden in prod, so
// there's no "if(!import.meta.env.DEV)" listener for them to guard here.
// Hides #perf itself, NOT just the inner #perfDevTools span: #perfDevTools
// is #perf's only child, so hiding just the child left the OUTER box (its
// own background/border/shadow/padding) empty but still visible — a blank
// chip sitting over the top-right corner of the graph in every release
// build, with nothing inside it to explain why it was there.
if(!import.meta.env.DEV) $("#perf").style.display="none";
// #devBadge (top-left "DEV" pill, see its own index.html doc comment) is the
// OPPOSITE default from #perf just above — display:none in the markup,
// shown here only when true — a deliberate fail-safe: if this line never
// ran at all (script error, disabled JS), a real `tauri build` never shows
// a dev indicator it can't back up, where #perf's own "visible by default,
// hidden here" would fail the OTHER way (a debug HUD stuck on in prod).
if(import.meta.env.DEV) $("#devBadge").style.display="flex";

/* ---- snapshot ribbon: an evenly-spaced list of the newest snapshots ----
   Deliberately NOT a time axis. Ticks used to be placed by log-compressed
   elapsed time, but a burst — or a long tail of old snapshots — then piled up
   in a dense cluster that read as noise. Now the newest `cap` snapshots are
   simply spaced evenly top-to-bottom (see ribbon.ts's ribbonTickFracs), so
   nothing ever heaps together and there's no zoom/time-window to reason about.
   Hover a tick for its age/sha/subject; click it to preview. The frac/tick
   constants + geometry live in the pure, unit-tested ./ribbon.ts. */
function positionTicks(){ const rb=$("#ribbon"); $$(".tick",rb).forEach(t=>t.remove());
  const H=rb.clientHeight; if(!H) return;
  // How many ticks fit at the minimum gap — the newest this-many are shown.
  const cap=Math.max(6,Math.floor(((RIBBON_BOT_FRAC-RIBBON_TOP_FRAC)*H)/RIBBON_MIN_TICK_PX));
  if(IN_TAURI){
    const within=Safety.snaps.slice(0,cap); // newest cap, evenly spaced
    if(!within.length) return;
    const fracs=ribbonTickFracs(within.length,H);
    within.forEach((s,i)=>{ const f=fracs[i];
      const ago=relTime(s.ts).replace(" ago",""), sha=(s.sha||"").slice(0,7), sub=(s.subject||"snapshot");
      // No native title: it's unclipped/unstyleable and, this close to the
      // narrow ribbon, renders past its edge on top of the graph's own text
      // — #deltaReadout (below) already shows the same info, safely
      // contained in a fixed corner of the canvas.
      const t=document.createElement("div"); t.className="tick"; t.style.top=(f*H)+"px";
      t.addEventListener("mouseenter",()=>{const d=$("#deltaReadout");d.textContent=ago+" ago · "+sha+" · "+sub.slice(0,48);d.classList.add("show");});
      t.addEventListener("mouseleave",()=>$("#deltaReadout").classList.remove("show"));
      t.addEventListener("click",(e)=>{ pulseTick(i); snapshotPreviewCtrl.showAt(within[i], e.clientX, e.clientY); });
      rb.appendChild(t); });
    return;
  }
  // Design-mode preview: a handful of synthetic snapshots, evenly spaced (the
  // ages only feed each demo tick's synthetic ts/subject, not its position).
  const demoAges=[90,1800,10800,86400,450000,1500000,6000000].slice(0,cap);
  const fracs=ribbonTickFracs(demoAges.length,H);
  demoAges.forEach((age,i)=>{ const f=fracs[i];
    const t=document.createElement("div"); t.className="tick"; t.style.top=(f*H)+"px";
    t.addEventListener("mouseenter",()=>{const d=$("#deltaReadout");d.textContent="main −"+(i+1)+" · HEAD moved · "+(1+i%3)+" refs changed";d.classList.add("show");});
    t.addEventListener("mouseleave",()=>$("#deltaReadout").classList.remove("show"));
    t.addEventListener("click",(e)=>{ pulseTick(i); snapshotPreviewCtrl.showAt({ ref:"refs/gitgui/backup/demo-"+i, ts: Math.floor(Date.now()/1000-age), sha: hhex(i+2), subject: MSGS[i%MSGS.length] }, e.clientX, e.clientY); });
    rb.appendChild(t); }); }
function pulseTick(i){const ticks=$$(".tick");const t=ticks[i]||ticks[0];if(t){t.classList.remove("pulse");void t.offsetWidth;t.classList.add("pulse");}}
// (The ribbon's old wheel-zoom + double-click-to-reset time-window controls
// were removed with the switch to plain even spacing — there is no time axis
// left to zoom or reset.)

/* ---- shared is-interacting flag → hard-pause Tama during pan/zoom ---- */
["wheel","pointerdown"].forEach(ev=>wrap.addEventListener(ev,()=>{},{passive:true}));

/* ============================================================
   10) FRAME LOOP + FPS meter
   ============================================================ */
function tick(now){
  const dt=now-perf.last; perf.last=now;
  if(Math.abs(state.scrollTarget-state.scrollTop)>0.4){state.scrollTop+=(state.scrollTarget-state.scrollTop)*0.3;dirty=true;}
  else if(state.scrollTop!==state.scrollTarget){state.scrollTop=state.scrollTarget;dirty=true;}   // final snap → one more (FULL) draw so canvasSt lands exact
  if(Math.abs(state.panTarget-state.panX)>0.4){state.panX+=(state.panTarget-state.panX)*0.3;dirty=true;}
  else if(state.panX!==state.panTarget){state.panX=state.panTarget;dirty=true;}
  if(state.stress){state.scrollTarget+=9;if(state.scrollTarget>=state.maxScroll)state.scrollTarget=0;dirty=true;}
  const selTarget=state.selectedRow>=0?0.20:0, hovTarget=(state.hoverRow>=0&&state.hoverRow!==state.selectedRow)?0.08:0;
  if(REDUCE_MOTION){ state.selectAlpha=selTarget; state.hoverAlpha=hovTarget; }
  else{
    if(Math.abs(selTarget-state.selectAlpha)>0.003){state.selectAlpha+=(selTarget-state.selectAlpha)*0.35;dirty=true;} else state.selectAlpha=selTarget;
    if(Math.abs(hovTarget-state.hoverAlpha)>0.003){state.hoverAlpha+=(hovTarget-state.hoverAlpha)*0.35;dirty=true;} else state.hoverAlpha=hovTarget;
  }
  state.isInteracting=dirty||state.pointerActive;
  if(state.isInteracting!==lastInteracting){Tama.setInteracting(state.isInteracting);lastInteracting=state.isInteracting;}
  // Render at reduced resolution while scrolling/panning, full resolution once it
  // settles — see setRenderDpr(). Triggered by EITHER pending motion (a wheel
  // fling that hasn't caught up) OR the content actually moving this frame — the
  // latter is what catches smooth trackpad scrolling, where the target stays close
  // to the current position so `pend` never grows but the graph is still moving
  // every frame. Hysteresis (both small to leave) avoids flip-flopping the canvas
  // size; a hover/selection redraw moves neither, so it stays crisp.
  const pendScroll=Math.abs(state.scrollTarget-state.scrollTop), pendPan=Math.abs(state.panTarget-state.panX);
  const pend=pendScroll+pendPan;
  const dScroll=Math.abs(state.scrollTop-prevScrollTop), dPan=Math.abs(state.panX-prevPanX);
  const zooming=layout.zoom!==prevZoom;
  prevScrollTop=state.scrollTop; prevPanX=state.panX; prevZoom=layout.zoom;
  const panning=pendPan>0.4||dPan>0.15;
  // lowRes (half-DPR + motion-blur trail) is now the fallback ONLY for pan/zoom —
  // motion that can't be scroll-blitted. Pure vertical scroll stays at FULL
  // resolution and is kept smooth by blitScroll() instead, so its text stays
  // readable (the whole point of this change). Blit is gated on full DPR, so
  // forcing half-DPR during vertical scroll would silently disable it.
  // Text is never dropped to keep up, either. A `fastScroll` flag used to skip
  // the per-row message/author/sha glyphs during a fast scroll; it was switched
  // off when blit landed, because blit keeps full detail and pan/zoom FULL
  // frames use lowRes instead. It then sat at `false` on every path, so the
  // skip never ran again and the branch was deleted (#89).
  if(panning||zooming) lowRes=true;
  else if(state.stress||pendScroll>0.4||dScroll>0.15) lowRes=false;   // vertical scroll → full res for the blit path
  else if(pend<3) lowRes=false;                                        // settled
  setRenderDpr(lowRes?Math.max(0.5,view.dpr*INTERACT_RES):view.dpr);
  if(dirty){
    // Scroll-blit only when the frame differs from the buffer by a pure vertical
    // scroll still EASING toward its target (buffer valid + same G + identical
    // key + settled fades + full DPR + no drag/bisect). The final snap frame and
    // every non-scroll change take the FULL path, which lands canvasSt exact.
    const easingScroll = state.stress || pendScroll>0.4;
    const needsFull = !bufferValid||G!==bufferG||!alphaSettled()||view.renderDpr!==view.dpr||state.drag||bisectDrawerCtrl.active()||G.N===0||bufferKeyNow()!==bufferKey;
    if(!needsFull && easingScroll && Math.abs(state.scrollTop-canvasSt)>0.01){ blitFrames++; blitScroll(); }
    else draw();
    totalDrawFrames++;
    dirty=false;
  }
  perf.frames++; perf.accum+=dt;
  if(perf.accum>=400){ perf.fps=perf.frames*1000/perf.accum; perf.frames=0; perf.accum=0;
    const first=Math.floor(state.scrollTop/layout.rowH), last=Math.floor((state.scrollTop+view.cssH)/layout.rowH);
    const blitPct=totalDrawFrames>0?Math.round(100*blitFrames/totalDrawFrames):0;
    $("#hud").innerHTML=`<b>${perf.fps.toFixed(0)}</b> fps · ${perf.lastDrawMs.toFixed(1)} ms · blit ${blitPct}% · rows ${first.toLocaleString()}–${Math.min(G.N-1,last).toLocaleString()}`;
    blitFrames=0; totalDrawFrames=0;
  }
  requestAnimationFrame(tick);
}

/* ============================================================
   11) BOOT
   ============================================================ */
// Shared by loadGraph()'s real-repo branch AND onGraphBatch() below (streaming
// growth) — builds the canvas's own `G` shape from whatever `BACKEND` (the
// SoA payload the Rust side sends, real field names) currently holds. Pulled
// out so growing G on every streaming batch doesn't duplicate this refs/
// allRefs-mapping logic. snapRows/snapTs stay empty here exactly like the
// single call site this replaces always left them (see this repo's own
// history: real snapshot coverage was never wired onto the canvas — only
// generateGraph()'s synthetic demo path ever populates them).
// One backend RefChip ({n,t}) -> the canvas's own chip shape.
function toChip(rc){ return {label:rc.n, kind:(rc.t==="tag"?"tag":rc.t==="head"?"head":rc.t==="remote"?"remote":"branch")}; }
// ADVERSARIALLY-FOUND FIX: onGraphBatch() used to append each batch's arrays
// via `dst.push(...src)` — spreading `src` into individual call arguments.
// `rows`/`lane`/`color`/`merge` are always exactly `batch_size` long (safe),
// but a batch's gap-segment count (gapTop/gapBot/gapColor) is NOT capped by
// batch_size — it scales with how many lanes are simultaneously active where
// that batch falls in history, which for a repo with genuinely wide/complex
// branching (many long-lived branches — e.g. a real checkout of CPython, not
// the linear synthetic repos this was benchmarked against) can run into the
// tens of thousands PER BATCH. Spreading an array that large into a function
// call hits JS engines' own argument-count limit and throws ("Maximum call
// stack size exceeded" or similar) — silently crashing onGraphBatch mid-
// batch, before BACKEND/G ever get updated and before `dirty` is ever set,
// which is exactly consistent with "Loading repository…" never clearing: the
// very first wide batch could crash before the canvas ever gets real data.
// A plain loop has no such limit regardless of array size.
function appendAll(dst, src){ for(let i=0;i<src.length;i++) dst.push(src[i]); }
// g.refs/g.allRefs are ALREADY fully populated by the time this runs — see
// startGraphStream() (seeds them empty) / onGraphBatch() (appends only the
// NEW rows' chips per batch) — never recomputed here from g.rows.
//
// ADVERSARIALLY-FOUND FIX: this used to re-derive refs/allRefs from g.rows
// via a full .map() on EVERY call, including every single streaming batch —
// harmless for the one-shot old design, but for a streaming 100k+-commit
// repo (e.g. a real checkout of CPython) that turned "grow G by one more
// batch" into "re-map the ENTIRE row list so far," making the total cost
// across ~100 batches roughly QUADRATIC (batch 1 remaps 1k rows, batch 50
// remaps 50k, batch 100 remaps 100k) — slower overall than the old single
// O(n) pass, not faster. allRefs: every ref on the row, not just the first —
// the backend already collects all of them (row.refs is a full Vec<RefChip>,
// see git_read.rs's collect_refs). Kept as a SEPARATE field (not a shape
// change to refs itself) since detail.svelte.ts/cmdk.svelte.ts's own G.refs
// fallback paths (no-BACKEND synthetic data only) still expect refs'
// original one-object-or-null shape.
function buildGFromBackend(g){
  return {N:g.n, commitLane:g.lane, commitColor:g.color, isMerge:g.merge,
     gapStart:g.gapStart, gapTop:g.gapTop, gapBot:g.gapBot, gapColor:g.gapColor, refs:g.refs, allRefs:g.allRefs, snapRows:[], snapTs:{},
     // recomputeLayout() reads this to size horizontal panning range (see
     // state.panX's own doc comment) — without it, G.laneCount was
     // undefined for every real repo, turning state.maxPanX into NaN.
     laneCount:g.laneCount};
}
function loadGraph(N){
  resize(); // ensure the canvas matches the current wrap size (cold Tauri windows can report 0×0 at boot)
  const t0=performance.now(); let NN, ms;
  if(BACKEND){
    G=buildGFromBackend(BACKEND);
    NN=BACKEND.commits; ms=performance.now()-t0;
  } else { G=generateGraph(N); NN=N; ms=performance.now()-t0; }
  state.selectedRow=-1; state.hoverRow=-1; state.scrollTop=state.scrollTarget=0; state.panX=state.panTarget=0;
  bisectDrawerCtrl.clearLocalMarks();
  recomputeLayout(); positionTicks();
  detailCtrl.showHero(NN, ms);
  Tama._tele(); dirty=true;
}
/* ============================================================
   12) REAL REPOSITORY (Tauri): open a repo -> Rust load_graph
   ============================================================ */
// Kick off a STREAMING graph load for `path` — load_graph itself now returns
// almost immediately with just a generation id (see src-tauri/src/commands.rs's
// own doc comment on why: the old design walked/laid-out/serialized the WHOLE,
// 50,000-commit-capped history before responding at all). Resets BACKEND to an
// empty-but-valid shape (same field names load_graph's old one-shot response
// used) so loadGraph(0) right after this still works unchanged, and bumps
// graphGeneration so onGraphBatch() below can tell this stream's batches apart
// from whatever a still-winding-down PREVIOUS stream might still deliver.
// ADVERSARIALLY-FOUND FIX: load_graph used to generate its OWN generation id
// server-side and hand it back as this command's return value — but the
// background walk it spawns starts running (on a separate OS thread)
// immediately, and can emit its very FIRST "graph-batch" event before this
// command's own IPC round-trip even finishes. graphGeneration was only ever
// set here AFTER `await tinvoke(...)` resolved, so that first event (the one
// specifically responsible for hiding the "Loading repository…" overlay —
// see onGraphBatch's own doc comment) would arrive while graphGeneration
// still held the PREVIOUS repo's id, get rejected as stale, and the overlay
// would keep spinning well past when real data had actually started
// streaming in. Now this file owns the id (a simple monotonic counter) and
// records it SYNCHRONOUSLY, before the `await` even starts, so no event can
// ever arrive "too early" relative to it.
let graphRequestSeq=0;
// ── Incremental-refresh state (see reloadGraph) ─────────────────────────────
// Most mutations don't change the commit DAG (checkout, branch/tag CRUD,
// staging) — reloadGraph classifies each refresh and, when the loaded set is
// provably unchanged, does a cheap refs-only update instead of re-walking the
// whole history. These track the last-loaded graph's identity to make that
// decision safely; when any check is uncertain, we fall back to a full reload.
//   loadedOids  — full 40-char oid of every currently-loaded commit (Gate A:
//                 "is this ref tip a commit we already have?"). Full oids, not
//                 the 7-char CommitMeta.sha, which collides at ~500k commits.
//   graphStreamComplete / lastLoadTruncated — the fast path is only valid once
//                 a load has fully finished and wasn't memory-capped (a partial
//                 or truncated loadedOids would falsely classify real commits
//                 as "already loaded").
//   loadedSeedTips / loadedHeadOid / lastRefSig — the last load/refresh's seed
//                 tips (Gate B: a removed tip can orphan commits → full reload),
//                 HEAD oid (moved ⇒ recompute dimming), and whole-ref-set
//                 signature (unchanged + HEAD unchanged ⇒ pure worktree change).
let loadedOids=new Set();
export let graphStreamComplete=false;
let lastLoadTruncated=false;
// Whether the last FINISHED load is known to be missing history it would
// otherwise have walked — memory-capped (payload.truncated) OR stopped by a
// revwalk error partway (payload.error). Both leave graphStreamComplete true
// over a graph that is genuinely incomplete, so "this ref's commit isn't in
// the loaded rows" stops meaning "nothing shown reaches it" and starts meaning
// "we never loaded that far". The sidebar's jumpToRef reads this (via
// bridge.ts) to pick that message instead of the not-reachable one.
//
// Deliberately SEPARATE from lastLoadTruncated rather than replacing it:
// lastLoadTruncated is the narrower fact (memory cap only), and it has two
// readers of its own — cacheCurrentGraph's "safe to cache" guard and
// tryFastRefresh's "is loadedOids trustworthy" guard. Both are about the
// INCREMENTAL machinery; this flag is about what to tell the user. See the
// KNOWN GAP note at tryFastRefresh, which the same widening would also fix.
export let graphIncomplete=false;
let loadedSeedTips=new Set();
let loadedHeadOid=null;
let lastRefSig=null;
// The `expanded` list the current rows were streamed with. head_ancestor_flags
// must lay rows out with the SAME list or its positional flags misalign, and the
// repo's live expanded set can move ahead of the rows (expandFold before its
// reload lands, Collapse all), so recomputeAncestorsAsync uses this snapshot.
let loadedExpanded=[];
// Whether the current rows were streamed folded (focus mode): GraphBatch.fold,
// the scope the walk itself read. The backend's registry is the source of truth
// and any window can toggle Focus for this repo, so this is never set from the
// sidebar — tryFastRefresh compares it with graph_fast_refresh's current fold,
// and head_ancestor_flags gets it so its positional flags match these rows.
let loadedFold=false;
// Warm-graph cache: keep the last few FULLY-loaded repo graphs in memory so
// switching back to one (the common superproject↔submodule↔sibling dance) is
// instant instead of a full re-stream. A deliberate memory-for-latency trade —
// a large repo's BACKEND is tens of MB, so this is capped at a handful of repos
// (LruCache evicts the least-recently-used past the cap). Each entry is a
// snapshot of everything restoreGraphFromCache() needs to put the graph straight
// back on screen: the CSR BACKEND + derived G, the incremental-refresh baseline
// (so a cheap reconcile can tell what changed while away), and the view state
// (scroll/selection) so you land exactly where you left. Per-process (a new
// window is a separate process), same as every other module var here.
const GRAPH_CACHE_CAP=8;
const graphCache=new LruCache(GRAPH_CACHE_CAP);
// Snapshot the CURRENTLY-open graph under its path before we navigate away, so a
// later return restores it. Only caches a FINISHED, non-truncated load — a
// half-streamed or memory-capped graph would restore wrong. "Non-truncated" is
// NOT the same as "whole": a load whose revwalk errored partway also finishes
// with lastLoadTruncated false and so IS cached, which is why the entry carries
// graphIncomplete along with it (see below) rather than the restore assuming
// the graph is complete. Cheap: it stores references, not deep copies (the live
// BACKEND/G are about to be REPLACED by the next load, never mutated in place,
// so the snapshot stays frozen).
function cacheCurrentGraph(){
  if(!CUR_REPO || !BACKEND || !graphStreamComplete || lastLoadTruncated) return;
  graphCache.set(CUR_REPO, {
    // BACKEND carries its own foldIndex, so the fold rows restore with it.
    backend:BACKEND, g:G, loadedOids, seedTips:loadedSeedTips, headOid:loadedHeadOid,
    refSig:lastRefSig, expanded:loadedExpanded, fold:loadedFold, refRot:new Map(refRot), scrollTarget:state.scrollTarget,
    // Carried through the cache rather than recomputed on restore: the guard
    // above rejects a TRUNCATED load, but not one whose revwalk errored partway
    // (that leaves lastLoadTruncated false), so an entry here can legitimately
    // be an incomplete graph. Hardcoding `false` on restore would tell the
    // sidebar the graph is whole when it isn't.
    incomplete:graphIncomplete,
  });
}
// Put a previously-cached graph for `path` straight back on screen — no stream,
// no wait. Returns true on a hit. openRepo() still refreshes the sidebar/safety/
// submodule panels and kicks off a cheap staleness reconcile (reloadGraph →
// tryFastRefresh) so a repo changed while we were away still converges. Removes
// the entry on restore (it's the live graph now; re-cached on the next
// switch-away) so the cache never double-holds the active repo.
function restoreGraphFromCache(path){
  const c=graphCache.get(path);
  if(!c) return false;
  graphCache.delete(path);
  BACKEND=c.backend; G=c.g; loadedOids=c.loadedOids;
  loadedSeedTips=c.seedTips; loadedHeadOid=c.headOid; lastRefSig=c.refSig; loadedExpanded=c.expanded; loadedFold=c.fold;
  graphStreamComplete=true; lastLoadTruncated=false; graphIncomplete=c.incomplete;
  refRot.clear(); for(const [k,v] of c.refRot) refRot.set(k,v);
  overflowHit.clear(); bufferValid=false;
  recomputeLayout();                                  // rebuild scroll bounds for this G.N
  state.scrollTop=state.scrollTarget=clampScroll(c.scrollTarget); // land back at the same place
  // Selection resets to none, exactly like a fresh load (loadGraph) would — the
  // detail panel goes back to the repo's hero splash rather than showing a
  // just-left repo's commit.
  state.selectedRow=-1; state.hoverRow=-1;
  detailCtrl.showHero(BACKEND.commits, 0);
  dropStaleFoldSummary();
  dirty=true;
  return true;
}
// Top-right "still loading" pill (see #loadingPill / index.html). Shown for the
// whole graph stream — from startGraphStream() until onGraphBatch() sees the
// stream's `done` — since the centered overlay hides on the FIRST batch while the
// rest keeps streaming in. `count` (the commits streamed so far) gives live
// progress so it reads as "still working" rather than a static spinner.
let loadingPillTimer=null;
function setGraphLoadingPill(on,count){
  const p=$("#loadingPill"); if(!p) return;
  if(on){
    const l=$("#loadingPillLabel"); if(l) l.textContent = count!=null&&count>0 ? t("topbar.loading")+" "+count.toLocaleString() : t("topbar.loading");
    // Delay the reveal so a repo that loads in well under this never flashes the
    // pill — only a genuinely-still-loading stream (which clears the timer late)
    // ever actually shows it.
    if(!p.classList.contains("show") && loadingPillTimer==null) loadingPillTimer=setTimeout(()=>{ loadingPillTimer=null; p.classList.add("show"); },180);
  } else {
    if(loadingPillTimer!=null){ clearTimeout(loadingPillTimer); loadingPillTimer=null; }
    p.classList.remove("show");
  }
}
// keepRows (reloadGraph only): leave the current BACKEND/G on screen and hold
// the fresh one in heldRows until this stream's first batch — see heldRows.
async function startGraphStream(path, keepRows=false){
  const myGen = ++graphRequestSeq;
  dlog("graph", "stream START gen", myGen, "—", path);
  graphGeneration = myGen;
  // foldIndex (member oid -> fold row) lives ON the BACKEND it describes, so the
  // keep-old-rows swap and the warm-graph cache always pair it with its rows.
  // `commits`: how many commits the rows stand for (a fold row is fold.count of
  // them) — what every "N commits" count shows; `n` is the row count.
  const fresh = { n:0, commits:0, oids:[], lane:[], color:[], merge:[], gapStart:[0], gapTop:[], gapBot:[], gapColor:[], rows:[], refs:[], allRefs:[], ncol:7, laneCount:0, foldIndex:new FoldIndex() };
  // Nothing worth keeping (no graph yet, or an empty one) → reset up front as before.
  if(keepRows && BACKEND && G && G.N>0){ heldRows={gen:myGen, backend:fresh}; setGraphStale(true); }
  else { dropHeldRows(); BACKEND = fresh; }
  // A fresh graph (repo switch or refresh) invalidates any per-commit label
  // rotation the user had spun up — the ref set itself may have changed.
  refRot.clear(); overflowHit.clear();
  // A fresh stream: the incremental-refresh baseline is now stale until this
  // load finishes. loadedOids is rebuilt from scratch as batches arrive; the
  // fast path (see reloadGraph) is disabled until `done` sets graphStreamComplete.
  graphStreamComplete=false;
  // The PREVIOUS repo's truncation/error says nothing about this one, and only
  // this stream's own `done` can decide. Its one reader (jumpToRef) can't even
  // reach it mid-stream — graphStreamComplete is false from here until `done`,
  // and that check comes first — so this is purely about never leaving the two
  // flags disagreeing.
  graphIncomplete=false;
  loadedOids=new Set();
  loadedExpanded=expandedFor(path);
  setGraphLoadingPill(true,0);
  // Batches arrive via the global "graph-batch" event (listener registered just
  // below, before the boot-time openRepo). This used a per-load ipc Channel to
  // dodge the off-thread-emit deadlock, but a Channel did NOT deliver in a
  // SECOND app instance (open-in-new-window is a whole separate process — the
  // new window's graph stayed blank). The backend now emits again, but via
  // emit_on_main (main-thread marshaled), so it's still deadlock-free. onGraphBatch
  // self-filters by generation, so a superseded stream's late batches are ignored.
  try{ await tinvoke("load_graph", { path, requestId: myGen, expanded: loadedExpanded }); }
  catch(e){
    // load_graph rejected (e.g. the repo can't be opened) — no batch will ever
    // arrive to swap the held rows out, so fall back to the old reset-up-front
    // behaviour now instead of leaving stale, non-interactive rows up forever.
    if(heldRows && heldRows.gen===myGen) swapInHeldRows();
    throw e;
  }
  return myGen;
}
// Registered ONCE, here in legacy/main.ts (not main.ts) and BEFORE the boot-time
// openRepo below, so a new window (?repo=) whose first graph load fires during
// boot can't miss early batches.
if(IN_TAURI) window.__TAURI__.event.listen("graph-batch", (e)=>onGraphBatch(e.payload));
// "graph-batch" event handler — grows BACKEND/G with one incremental slice
// at a time as the backend's revwalk+layout produces it, instead of the old
// "wait for one giant response, then populate everything at once" shape.
//
// G is REASSIGNED (a new object) on every batch, never mutated in place —
// load-bearing, not just style: cmdk.svelte.ts's own search-index cache
// (`show()`'s `cacheG !== bridge.G` check) only rebuilds when G's object
// REFERENCE changes, so an in-place mutation here would make ⌘K permanently
// stop discovering any commit that streamed in after the first time it was
// ever opened.
//
// G.N is kept in EXACT lockstep with how many rows/lane/color/merge entries
// are actually present after each batch — never ahead of them. draw()'s own
// per-row indexing (G.commitLane[r] etc.) is NOT null-safe the way
// hhex()/msgOf()/authorOf() are (see those functions' own doc comments): an
// out-of-range read silently draws nothing (NaN canvas coordinates), so this
// invariant is what keeps that indexing safe by construction rather than
// needing new bounds checks sprinkled through draw() itself.
function onGraphBatch(payload){
  if(!payload || payload.generation!==graphGeneration || !BACKEND) return; // stale/superseded — ignore
  // First batch of a keepRows reload: swap the held (empty) BACKEND in and reset
  // G/selection/scroll NOW, in the same task that appends this batch below, so
  // the old rows go straight to the new ones without an empty frame between.
  if(heldRows && heldRows.gen===payload.generation) swapInHeldRows();

  // ADVERSARIALLY-FOUND FIX: the "Loading repository…" overlay used to only
  // hide in openRepo()'s own `finally`, which doesn't run until its ENTIRE
  // tail finishes — sidebarCtrl.refresh, Safety.refresh, bisectCtrl.probeOnOpen,
  // AND repoSummaryCtrl.maybeAutoShow (which, on a repo's first-ever open, runs
  // its OWN separate blocking git-log walk, up to 20,000 commits). Streaming
  // load_graph itself didn't help this overlay at all — it just made the
  // canvas underneath it start filling in faster while the spinner stayed up
  // regardless, for a real large repo (e.g. CPython's own history) easily
  // outlasting the graph load itself. The overlay's actual job is just "the
  // canvas has nothing current to show yet" — true from the empty
  // loadGraph(0) right after startGraphStream() until THIS, the first real
  // batch, arrives; hiding it here (not in openRepo()'s finally, which still
  // hides it too, as a fallback for the open-FAILED path where no batch ever
  // arrives at all) is what actually fixes the perceived wait.
  const graphLoading=$("#graphLoading");
  if(graphLoading) graphLoading.style.display="none";

  const firstRow=BACKEND.rows.length;
  appendAll(BACKEND.rows, payload.rows);
  // Full oids, parallel to rows — used by the fast-refresh gates (see
  // reloadGraph). Accumulated into the loadedOids Set here too, incrementally,
  // so membership stays O(1) without ever rebuilding the Set from BACKEND.rows.
  appendAll(BACKEND.oids, payload.oids);
  for(let i=0;i<payload.oids.length;i++) loadedOids.add(payload.oids[i]);
  // Fold rows: index their members (goToOid into a fold) and count them as
  // loaded — they're in the walk, just not on their own rows, and Gate A must
  // not read "a ref tip on a folded commit" as new commits.
  for(let i=0;i<payload.rows.length;i++){
    const f=payload.rows[i].fold;
    if(!f) continue;
    BACKEND.foldIndex.add(firstRow+i, f);
    for(const m of f.members) loadedOids.add(m);
  }
  appendAll(BACKEND.lane, payload.lane);
  appendAll(BACKEND.color, payload.color);
  appendAll(BACKEND.merge, payload.merge);
  // Incrementally append THIS batch's own refs/allRefs chips — O(batch size),
  // not O(total rows so far). See buildGFromBackend's own doc comment for why
  // that distinction is exactly what keeps a big streamed repo's total cost
  // linear instead of quadratic.
  for(const row of payload.rows){
    BACKEND.refs.push(row.refs.length ? toChip(row.refs[0]) : null);
    BACKEND.allRefs.push(row.refs.map(toChip));
  }
  // Rebuild the running CSR gapStart index from this batch's own per-row
  // gapCounts — the wire protocol never transmits gapStart itself (see
  // model.rs's own GraphBatch doc comment), only enough to reconstruct it
  // incrementally, the same way this loop's cumulative sum works.
  let idx=BACKEND.gapTop.length;
  for(const count of payload.gapCounts){ idx+=count; BACKEND.gapStart.push(idx); }
  appendAll(BACKEND.gapTop, payload.gapTop);
  appendAll(BACKEND.gapBot, payload.gapBot);
  appendAll(BACKEND.gapColor, payload.gapColor);
  BACKEND.n = BACKEND.rows.length;
  BACKEND.commits += commitsIn(payload.rows);
  BACKEND.ncol = payload.ncol;
  BACKEND.laneCount = payload.laneCount;
  loadedFold=!!payload.fold; // the same on every batch of a walk

  G=buildGFromBackend(BACKEND);
  recomputeLayout(); // grows contentH/maxScroll to match the now-larger G.N
  if(pendingAnchor && payload.generation>pendingAnchor.after){
    const i=payload.oids.indexOf(pendingAnchor.oid);
    if(i>=0){ state.scrollTop=state.scrollTarget=clampScroll((firstRow+i)*layout.rowH-pendingAnchor.offset); pendingAnchor=null; }
  }
  detailCtrl.showHero(BACKEND.commits, payload.elapsedMs); // live-updating "N commits laid out in M ms"
  dirty=true;
  // ADVERSARIALLY-FOUND FIX: a real repo with a wide/dense stretch of history
  // (many simultaneously open branch lanes) can have the backend emit dozens
  // of "graph-batch" events within a handful of milliseconds — each one
  // individually cheap, but back-to-back IPC event dispatches can occupy the
  // main thread long enough that the separate requestAnimationFrame loop
  // (tick(), which is what actually notices `dirty` and calls draw()) never
  // gets a turn until the whole burst drains. The user-visible result: the
  // canvas stays on whatever it last painted (often still blank, right after
  // the loading overlay's own hide) for the ENTIRE burst, then the fully-
  // streamed graph pops in all at once once things quiet down — instead of
  // growing visibly, incrementally, the way each individual batch arriving
  // should look. Forcing a real (not just dirty-flagged) draw() here, but
  // throttled to roughly one per frame, guarantees the canvas keeps actually
  // painting DURING a burst rather than only after it, without redundantly
  // redrawing far more often than the display can even show.
  // Just flag the canvas dirty and let the rAF tick() loop coalesce painting to
  // ONE draw per frame. This used to force a synchronous draw() here on a
  // WALL-CLOCK 16ms gate — but on a slow (software-rasterised) canvas each
  // onGraphBatch already takes far longer than 16ms, so the gate passed on EVERY
  // batch, turning a backlog of N queued "graph-batch" events into N full
  // back-to-back draws. Opening a second large repo mid-stream then had to drain
  // that whole backlog (each batch = append + a full ~70ms draw) before the new
  // load's generation flip made the rest cheap, freezing the main thread for tens
  // of seconds. onGraphBatch is now cheap (append + flag), so the queue drains
  // fast and tick() still paints the graph growing in a frame at a time.
  dirty=true;
  // Live-update the top-right loading pill's count, and hide it on `done` (which
  // fires for success, truncation AND error — see below), so it never sticks.
  setGraphLoadingPill(!payload.done, BACKEND.commits);

  if(payload.done){
    // The load is now complete — enable the incremental fast path and record
    // whether it was memory-capped (a truncated loadedOids can't safely answer
    // "is this commit loaded?", so a truncated load forces full reloads).
    graphStreamComplete=true;
    lastLoadTruncated=!!payload.truncated;
    // Assigned unconditionally (not just when one of the two is set), so a
    // clean finish clears whatever the previous load left behind.
    graphIncomplete=!!payload.truncated||!!payload.error;
    // The `ancestor`/dimming bit is no longer computed during the stream — that
    // needed an up-front full HEAD-ancestor revwalk that delayed the very first
    // frame (see commands.rs `stream_graph_core`). Now that the whole set is
    // loaded, fill the dimming in OFF the critical path via the same positional
    // recompute a checkout already uses. Skipped on a walk error: a partial graph
    // would otherwise trip recomputeAncestorsAsync's n-guard into a resync reload
    // of an already-degraded load. (On success/truncated, BACKEND.n is final and
    // head_ancestor_flags honours the same cap, so the counts line up.)
    if(!payload.error) recomputeAncestorsAsync();
    dlog("graph", "stream DONE gen", payload.generation, "—", BACKEND.n, "rows /", BACKEND.commits, "commits in", payload.elapsedMs.toFixed(0)+"ms", payload.truncated?"(truncated)":"", payload.error?("error: "+payload.error):"");
    // Establish the fast-refresh baseline (seed tips / HEAD oid / ref signature)
    // for THIS load, generation-guarded so a newer load's baseline can't be
    // clobbered by an older snapshot resolving late. Best-effort: if it never
    // resolves, reloadGraph just re-fetches fresh state and compares.
    snapshotGraphBaseline(graphGeneration);
    if(payload.error){ Tama.warn(t("legacy.history_stopped_early",{error:payload.error}),5000); }
    // Distinct from a genuine walk error (above) — the walk didn't fail, it
    // just has more history than commands.rs's MAX_LIVE_COMMITS is willing
    // to hold in memory at once. Surfacing this explicitly matters: without
    // it, a capped load looks byte-for-byte identical to a real "that's the
    // whole history" finish, silently hiding the fact that older commits
    // past this point aren't loaded (and won't be found by search/⌘K/jump-
    // to-commit either).
    else if(payload.truncated){ Tama.set("curious"); Tama.warn(t("legacy.history_truncated",{count:BACKEND.commits.toLocaleString()}),6500); }
    else { Tama.set("curious"); Tama.say(t("legacy.history_loaded",{count:BACKEND.commits.toLocaleString(),ms:payload.elapsedMs.toFixed(0)}),4200); }
    // Never delivered (the commit is gone) — don't leak into the next load.
    if(pendingAnchor && payload.generation>pendingAnchor.after) pendingAnchor=null;
    if(pendingReselect && !(pendingReselect.oid && payload.generation<=pendingReselect.after)){
      const target=resolveReselect(pendingReselect, BACKEND.oids, BACKEND.rows, BACKEND.foldIndex);
      if(target.kind==="row"){
        select(target.row);
        // Center within the scrollable viewport BELOW the pinned header
        // (view.cssH-bandH()), not the full canvas height — see bandH()'s comment.
        if(target.center) state.scrollTarget=clampScroll(target.row*layout.rowH-(view.cssH-bandH())/2);
        dirty=true;
      } else if(target.kind==="workdir"){ selectWorkdir(); }
      pendingReselect=null;
    }
    dropStaleFoldSummary();
  } else if(BACKEND.n<=(payload.rows.length)){
    // First batch of a fresh stream — a lighter-weight "still going" hint
    // than the final toast above, so a big repo doesn't look hung between
    // "Loading…" and "Loaded" while the rest streams in.
    Tama.set("thinking"); Tama.say(t("legacy.history_loading",{count:BACKEND.commits.toLocaleString()}),4200);
  }
}
// Last path segment of an absolute repo path, for display only (e.g. the
// "← Back to <parent repo name>" affordance below) — the ONE place this trimming/splitting happens, reused
// everywhere a repo path needs to become a short display name rather than
// re-deriving it ad hoc at each call site.
function repoBasename(path){ return path.replace(/[\/\\]+$/,"").split(/[\/\\]/).pop() || path; }
// Returns true when the repo actually loaded, false when load_graph (or any
// step) failed. Never throws — callers that don't care (pickRepo) can ignore
// the result, while the setup wizard uses it to keep its done-step overlay up
// so the user can retry "Open repository" instead of being dumped out silently.
let openRepoBusy=false;
async function openRepo(path){
  if(openRepoBusy) return false;
  openRepoBusy=true;
  dlog("repo", "openRepo", path);
  // Warm-cache the repo we're LEAVING (its live BACKEND/G, still fully loaded)
  // before anything below replaces it, so returning to it later is instant. Reads
  // the current CUR_REPO/BACKEND/scroll — all still the outgoing repo's here.
  cacheCurrentGraph();
  // Invalidate any still-streaming graph's generation RIGHT NOW — before the
  // awaits below (and before startGraphStream() sets the real one for this open).
  // If the previous repo was still streaming in, its already-queued "graph-batch"
  // events would otherwise drain as the CURRENT generation (each paying a full
  // append + draw) until startGraphStream() finally flips the generation several
  // awaits later; bumping it here makes those stale batches hit onGraphBatch's
  // cheap early-return immediately, so opening a second large repo mid-stream
  // doesn't have a backlog to churn through. startGraphStream() bumps again for
  // the new stream, which is what the backend's request_id will actually match.
  graphGeneration = ++graphRequestSeq;
  // A held same-repo reload swap (and its reselect) is moot — this open replaces
  // the graph itself, and the old repo's selection means nothing in the new one.
  dropHeldRows(); pendingReselect=null; pendingAnchor=null;
  // An automated bisect run (bisect_run_start) is a real, long-lived blocking
  // Tauri call actually executing the user's command against THIS repo's
  // working tree. Switching repos out from under it would leave it running
  // headlessly against a repo the UI can no longer see or stop, with
  // "bisect-run-progress" events silently misapplied once CUR_REPO moves on
  // below — so request cancellation first (best-effort, see
  // bisectCtrl.cancelIfRunning's own documented TOCTOU note).
  await bisectCtrl.cancelIfRunning();
  // The graph canvas keeps rendering whichever repo was open before (see
  // index.html's own comment on #graphLoading) — nothing else in the main
  // frame otherwise hints that it's showing stale data while load_graph is
  // in flight. Hidden again in the `finally`
  // below, not just around loadGraph() — Dashboard.svelte's own
  // openRepository() closes its modal BEFORE awaiting this whole function,
  // so this overlay is the only cue left once that modal is gone.
  // The overlay is shown only on a real (streamed) load below — a warm-cache hit
  // paints instantly and needs no "Loading…" cue. Declared here for the finally.
  const graphLoading=$("#graphLoading");
  Tama.set("thinking");
  try{
    // Warm-cache hit: put the previously-loaded graph straight back on screen —
    // no stream, no overlay, no wait. Miss: show the overlay and stream fresh
    // (load_graph itself returns almost instantly — a generation id, not the
    // whole graph — then batches arrive via onGraphBatch).
    const cacheHit=restoreGraphFromCache(path);
    if(!cacheHit){
      if(graphLoading) graphLoading.style.display="";
      await startGraphStream(path);
    }
    CUR_REPO = path;
    // #39: tell the backend this window now shows `path`, so a later
    // `gitcat <same repo>` focuses this window instead of opening a duplicate.
    // Fire-and-forget; re-keys on an in-place repo switch (see instance_focus.rs).
    if(IN_TAURI) void commands.setOpenRepo(path);
    // Auto-prune old Safety-Manager snapshots per the user's retention policy,
    // once per repo-open. Fire-and-forget (never awaited — must not delay the
    // open); a no-op unless the policy is set to something other than "off".
    void pruneSnapshotsPerPolicy(path);
    // If this repo was left mid-conflict (a cherry-pick/merge/rebase/… from a
    // prior session or the command line), surface the resolver so it can be
    // resolved/aborted in-app instead of dead-ending on "already in progress".
    void resolver.openIfInProgress(path);
    // Switching repos must close the pinned "Uncommitted changes" panel (if
    // open) FIRST — its file list belongs to whichever repo was open when
    // select() last populated it. Left open here, it would keep showing the
    // OLD repo's stale files while every Stage/Unstage/Discard/Commit button
    // reads the clicked file path from that stale list combined with the
    // NEW repo path (CUR_REPO, just reassigned above) — silently acting on
    // the wrong repo+file combination. deselect() mirrors bootEmpty()'s own
    // reset sequence; a later selectWorkdir() reopens it against the new repo.
    workdirCtrl.deselect();
    // Undoes bootEmpty()'s own hide — a no-op unless the repo being opened
    // right now was reached via closeRepo() first.
    const bp=$(".branch-pill"); if(bp) bp.style.display="";
    // MISS only: BACKEND is empty at this point (startGraphStream() just reset
    // it) — this paints the canvas's OWN empty/reset state immediately;
    // onGraphBatch() (registered in legacy/main.ts) takes over from here as
    // "graph-batch" events stream in, growing BACKEND/G and eventually
    // showing the "Loaded N commits…" toast itself once the walk finishes. On a
    // cache HIT the restored graph is already on screen — nothing to reset.
    if(!cacheHit) loadGraph(0);
    await sidebarCtrl.refresh(CUR_REPO);
    await Safety.refresh();
    // Auto-detect where this repo sits in any submodule hierarchy and refresh the
    // submodule-nav strip — the SINGLE owner of NAV_STACK. Because this runs for
    // EVERY open (picker, dashboard, deep-link, in-app sibling/tree/back jump),
    // the strip is always right: a directly-opened submodule shows its parent +
    // siblings, and switching repos never leaves a stale breadcrumb. NAV_STACK is
    // now a cache of git's own answer (submodule_superproject_chain) rather than a
    // hand-tracked stack. Best-effort: any failure just yields a standalone repo.
    try{
      const chainRes=await commands.submoduleSuperprojectChain(path);
      NAV_STACK.length=0;
      if(chainRes.status==="ok") for(const p of chainRes.data) NAV_STACK.push(p);
    }catch(e){ console.error("superproject chain", e); NAV_STACK.length=0; }
    await submoduleNavCtrl.refresh(CUR_REPO);
    // Cache HIT: the graph was restored from memory instantly. Reconcile any
    // change that landed while we were away — cheap (a single graphFastRefresh
    // compare) when nothing changed, a full re-stream only if it did. Reset the
    // "thinking" mascot (no onGraphBatch runs on a hit to do it). Fire-and-forget
    // so the instant restore isn't blocked on the reconcile.
    if(cacheHit){
      Tama.set("curious"); Tama.say(t("legacy.back_to_repo",{name:repoBasename(path)}),1800);
      void reloadGraph(true);
    }
    // Live refresh: watch this repo's git-dir for changes made outside the
    // app (terminal commits, another tool, a background fetch) — see
    // src-tauri/src/watch.rs. Best-effort: a watch failure shouldn't block
    // opening the repo, the app still works fine (just without live
    // refresh — the manual Refresh button still forces the same resync).
    // Was console.error-only — a failure here was otherwise invisible unless
    // someone happened to have DevTools open, so live-refresh-not-working
    // reports had no way to distinguish "the watch never armed at all" (a
    // real, surfaced error) from "it armed fine but genuinely saw no fs
    // events" (silent either way, but now at least ONE of the two classes
    // is no longer silent).
    tinvoke("watch_repo",{path}).catch(e=>{ Tama.warn(t("legacy.watch_failed",{error:e})); console.error("watch_repo",e); });
    // Multi-repo dashboard (backlog #11): auto-track whichever repo was just
    // opened (real open OR submodule nav OR the setup wizard's finish() —
    // every one of them funnels through this one openRepo() success path) so
    // the dashboard's tracked list naturally accumulates "things I've opened"
    // with no per-call-site wiring needed elsewhere. Fire-and-forget, same
    // best-effort reasoning as watch_repo just above — a registry-write
    // failure (e.g. a read-only app config dir) must never block opening the
    // repo itself.
    tinvoke("track_repo_opened",{path}).catch(e=>console.error("track_repo_opened",e));
    repoTabsCtrl.onRepoOpened(path);
    // Runs after loadGraph() (which resets the local bisect row-model) so a
    // recovered live bisect's canvas cues aren't immediately wiped out; and
    // after the "Loaded N commits" toast so a recovery notice (if any) is the
    // last, most relevant thing the user sees — it deliberately overrides the
    // generic greeting rather than racing it.
    await bisectCtrl.probeOnOpen(path);
    // Repository Summary: auto-shows itself, but only the very first time
    // THIS path has ever been opened in GitCat (see
    // claim_repo_summary_first_open) — placed last, same "don't race a more
    // relevant notice" reasoning as probeOnOpen immediately above. Best-effort
    // and self-contained (own try/catch), so it can never block opening the
    // repo — same as watch_repo/track_repo_opened above.
    await repoSummaryCtrl.maybeAutoShow(path);
    // PER-43: fire plugin lifecycle hooks for this open (repo-opened / -switched).
    // Fire-and-forget observers — never blocks the open (own async + try/catch).
    pluginHooksCtrl.onRepoOpened(path);
    return true;
  }catch(e){ setGraphLoadingPill(false); Tama.warn(t("legacy.open_repo_failed",{error:be(e)}),5000); console.error(e); return false; }
  finally{ openRepoBusy=false; if(graphLoading) graphLoading.style.display="none"; }
}
/* ------------------------------------------------------------
   12a) SUBMODULE NAVIGATION STACK — "enter" a submodule (become its own
   fully active repo, reusing openRepo above verbatim) and "go back" out.
   ------------------------------------------------------------
   Tracks the absolute path of every ancestor repo the user has navigated
   INTO a submodule from. A plain array, exported (live binding, same as
   CUR_REPO above — see bridge.ts's own file header) and always mutated IN
   PLACE (push/pop/length=0), never reassigned: the SAME array object is
   shared with every importer, so there's nothing that could go stale.
   Arbitrary nesting depth is just arbitrary stack depth — entering a
   submodule-of-a-submodule pushes twice, going back twice returns to the
   original top-level repo.
   openRepo() itself deliberately never touches this stack — it's used both
   for "open a fresh repo via the picker" (which must NOT push) and
   internally by both functions below (which push/pop it themselves around
   their own call to openRepo). pickRepo() (below) clears it outright: once
   the user's deliberately left the chain to open something unrelated, going
   back no longer makes sense. */
export let NAV_STACK=[];
// THE submodule-navigation entry point: just open `absolutePath` (SubmoduleInfo's
// own field / a NAV_STACK entry — never string-concatenated here). openRepo()
// now re-derives NAV_STACK from git's own superproject chain and refreshes the
// nav strip on every open (see its body above), so there's nothing to track by
// hand: entering a child, hopping to a sibling, jumping to any ancestor or an
// arbitrary tree node are ALL just "open that repo", and the strip follows. This
// stays a named function so the submodule-nav strip + sidebar can bridge it.
async function navigateToRepo(absolutePath){
  return openRepo(absolutePath);
}
// The sidebar's per-row "Open" — same thing, kept by name for that caller.
async function enterSubmodule(absolutePath){
  return openRepo(absolutePath);
}
// (The old topbar "← Back to <parent>" button — goBackToParent() +
// updateBackToParentBtn() — was removed once the submodule-nav strip's breadcrumb
// made jumping to ANY ancestor a click away, superseding a one-level-back button.)
// Called from ~10 different sites (every real mutation across every island)
// with no shared lock of its own before this guard — two callers firing back
// to back could overlap two load_graph calls and race on BACKEND/state.
//
// ADVERSARIALLY-FOUND FIX: a call arriving while another is already running
// used to just return early and be silently dropped forever — no queued
// follow-up. That's fine when the caller is about to trigger its OWN later
// reload anyway, but the live-refresh "repo-changed" listener has no such
// second chance: if its reload lands mid-flight behind some other mutation's
// own reloadGraph() call, the external change it was reporting would never
// get reflected until some UNRELATED later action happened to reload again.
// reloadGraphPending remembers "one more reload is owed" and the loop below
// drains it after the in-flight one finishes, coalescing any number of
// overlapping requests into exactly one extra pass — never zero.
let reloadGraphBusy=false;
let reloadGraphPending=false;
let reloadGraphPendingPreserveRow=false;
let reloadGraphPendingForceFull=false;

// Re-map every loaded row's ref chips from a graph_fast_refresh snapshot,
// joining by FULL oid (BACKEND.oids[r]) — the chips come straight from the
// backend's own collect_refs + filter_hidden_chips, so they're byte-identical
// to what a full reload would produce (no re-sort/peel divergence). Writes all
// three chip surfaces a full load fills: rows[r].refs (raw {n,t}, read by ⌘K),
// refs[r] (primary chip) and allRefs[r]. G must be REASSIGNED after this by the
// caller so cmdk/blame/filehistory/pickaxesearch caches (keyed on G identity)
// invalidate. O(loaded rows), no git access.
function applyRefChips(refChips){
  const map=new Map();
  for(const [oid,chips] of refChips) map.set(oid,chips);
  const N=BACKEND.n;
  for(let r=0;r<N;r++){
    const chips=map.get(BACKEND.oids[r]) || [];
    BACKEND.rows[r].refs=chips;
    BACKEND.refs[r]=chips.length ? toChip(chips[0]) : null;
    BACKEND.allRefs[r]=chips.map(toChip);
  }
}

// After a checkout (HEAD moved among already-loaded commits), recompute ONLY
// the per-row `ancestor` (dimming) bits — a cheap backend bitvector walk, not a
// full graph rebuild (see head_ancestor_flags). Fired-and-forgotten so the
// instant chip/HEAD-marker update isn't blocked; the dimming just settles a
// beat later. Guarded three ways so a stale/again-superseded result can never
// paint the wrong graph: the generation must be unchanged, BACKEND.n must be
// what it was at call time, and the returned row count must still match — a
// mismatch means the reachable set changed under us (a real external change),
// so we resync with a full reload instead of applying misaligned flags.
function recomputeAncestorsAsync(){
  const genAtCall=graphGeneration;
  const nAtCall=BACKEND?BACKEND.n:-1;
  const repo=CUR_REPO;
  commands.headAncestorFlags(repo, loadedFold, loadedExpanded).then(res=>{
    if(res.status!=="ok") return;
    if(graphGeneration!==genAtCall || !BACKEND || BACKEND.n!==nAtCall || CUR_REPO!==repo) return;
    const af=res.data;
    if(af.n!==BACKEND.n){ void reloadGraph(true); return; }
    const f=af.flags;
    for(let r=0;r<BACKEND.n;r++) BACKEND.rows[r].ancestor=!!f[r];
    bufferValid=false; dirty=true;   // ancestor bits mutated in place (G identity unchanged) → force a full re-render, not a blit
  }).catch(()=>{});
}

// Record the fast-refresh baseline (seed tips / HEAD oid / ref signature) for
// the just-finished load, so the NEXT reloadGraph can tell what changed.
// Generation-guarded: if a newer load has started by the time this resolves,
// that load owns the baseline and this stale snapshot is dropped.
function snapshotGraphBaseline(gen){
  const repo=CUR_REPO;
  commands.graphFastRefresh(repo).then(r=>{
    if(r.status!=="ok" || graphGeneration!==gen || CUR_REPO!==repo) return;
    const d=r.data;
    loadedSeedTips=new Set(d.seedTips);
    loadedHeadOid=d.headOid;
    lastRefSig=d.refSig;
  }).catch(()=>{});
}

// The cheap classifier. Returns true when it fully handled the refresh (either
// a refs-only fast path or a no-op for a pure working-tree change), false when
// the loaded commit set may have changed and a full reload is required. The
// invariant: whenever anything is uncertain, return false — a full reload is
// always correct, the fast path is only ever an optimization.
async function tryFastRefresh(){
  // Guard 1: only a COMPLETE, non-truncated load has a trustworthy loadedOids
  // to answer "is this commit already loaded?" — mid-stream or memory-capped,
  // fall back to full reload.
  //
  // KNOWN GAP (deliberately NOT fixed here — widening this changes reload
  // behaviour well beyond the sidebar-jump work that added graphIncomplete):
  // a load whose revwalk ERRORED partway also has a knowingly-partial
  // loadedOids, but it leaves lastLoadTruncated false (only payload.truncated
  // sets that), so it slips through this guard and a refs-only fast refresh
  // keeps serving the degraded graph instead of re-walking. graphIncomplete
  // (declared beside graphStreamComplete above) is exactly that broader fact;
  // testing it here instead would close this.
  if(!BACKEND || !graphStreamComplete || lastLoadTruncated){ dlog("reload", "FULL — buffer not ready", lastLoadTruncated?"(truncated)":"(streaming)"); return false; }
  let cur;
  try{
    const r=await commands.graphFastRefresh(CUR_REPO);
    if(r.status!=="ok"){ dlog("reload", "FULL — graphFastRefresh failed:", r.error); return false; }
    cur=r.data;
  }catch(e){ dlog("reload", "FULL — graphFastRefresh threw:", String(e)); return false; }

  // Focus-pinned mode: a fold other than the one the rows were streamed with
  // (another window toggled Focus) is a full reload, and so, in focus mode, is
  // ANY HEAD or ref change — row ORDER (and so the folds and the positional
  // ancestor flags) depends on where they sit, and the n-guard can't catch a
  // re-split with equal n. refSig is the backend's whole-ref-set signature,
  // the same one the no-op check below compares.
  if(mustFullReload({fold:loadedFold, head:loadedHeadOid??"", refSig:lastRefSig??""}, {fold:!!cur.fold, head:cur.headOid??"", refSig:cur.refSig??""})){
    dlog("reload", "FULL — focus mode changed, or HEAD/refs moved in focus mode"); return false;
  }

  // Check actual membership BEFORE trusting the baseline. A commit can
  // land between the last walk and snapshotGraphBaseline, so the signature
  // and HEAD may already match even though the graph lacks the new tip.
  // Gate A — a current seed tip or HEAD is a commit we DON'T have loaded ⇒ new
  // commits exist (commit/merge/rebase/pull/fetch/…) ⇒ full reload.
  for(let i=0;i<cur.seedTips.length;i++) if(!loadedOids.has(cur.seedTips[i])){ dlog("reload", "FULL — new commits (Gate A: unloaded tip)"); return false; }
  if(cur.headOid!=null && !loadedOids.has(cur.headOid)){ dlog("reload", "FULL — new commits (Gate A: unloaded HEAD)"); return false; }

  // Pure working-tree change (staging, an external edit): the entire ref set
  // and HEAD are unchanged, so the graph needs no work at all — the caller's
  // own workdir refresh updates the uncommitted-changes badge.
  if(cur.refSig===lastRefSig && cur.headOid===loadedHeadOid){ dlog("reload", "no-op — pure worktree change (no graph work)"); return true; }

  // Gate B — a previously-loaded seed tip is gone ⇒ a branch was deleted or
  // moved backward, which can orphan commits we're still showing ⇒ full reload.
  const curTipSet=new Set(cur.seedTips);
  for(const t of loadedSeedTips) if(!curTipSet.has(t)){ dlog("reload", "FULL — tip removed (Gate B: possible orphans)"); return false; }

  // Fast path: only refs (and maybe HEAD) moved among already-loaded commits.
  applyRefChips(cur.refChips);
  G=buildGFromBackend(BACKEND);   // reassign, never mutate (cache invalidation)
  dirty=true;
  const headMoved = cur.headOid!==loadedHeadOid;
  dlog("reload", "FAST — refs remapped", headMoved?"+ HEAD moved (recompute dimming)":"(refs/tags only)");
  // Advance the baseline before any async work / re-entrant refresh sees it.
  loadedSeedTips=curTipSet; loadedHeadOid=cur.headOid; lastRefSig=cur.refSig;
  // Pill + refs tree + auto-visibility (keeps its own sameLocal&&sameRemote echo
  // guard — a checkout that auto-hides a branch persists that, which reloads the
  // graph in full on its own, so this fast pass must not be the last word on
  // which rows are shown). Safety.refresh keeps the undo count current for the
  // DAG-preserving mutations that still take a snapshot (e.g. checkout).
  await sidebarCtrl.refresh(CUR_REPO); await Safety.refresh();
  if(headMoved) recomputeAncestorsAsync();
  return true;
}

// Called from ~30 mutation sites across every island, plus the external-change
// watcher/poll. Classifies each refresh (tryFastRefresh) and only re-walks the
// whole history when the commit DAG may actually have changed — see this file's
// incremental-refresh state block. The coalescing loop below (unchanged) still
// drains any refresh that arrived mid-flight into exactly one extra pass.
async function reloadGraph(preserveRow, forceFull=false){
  if(!IN_TAURI||!CUR_REPO) return;
  if(reloadGraphBusy){
    reloadGraphPending=true;
    reloadGraphPendingPreserveRow = reloadGraphPendingPreserveRow || !!preserveRow;
    reloadGraphPendingForceFull = reloadGraphPendingForceFull || !!forceFull;
    return;
  }
  reloadGraphBusy=true;
  try{
    let nextPreserveRow=preserveRow, nextForceFull=forceFull;
    for(;;){
      try{
        // Cheap path first; only a false return falls through to a full re-walk.
        // forceFull SKIPS the fast path — the manual Refresh button (the user's
        // escape hatch for a graph that looks stale, e.g. a branch created
        // outside the app) must be a guaranteed COMPLETE resync, same as
        // reopening the repo, never an incremental fast refresh that could miss
        // a ref/commit an edge case didn't classify.
        const handled = nextForceFull ? false : await tryFastRefresh();
        if(!handled){
          const selRow = nextPreserveRow && state.selectedRow>=0 && BACKEND && BACKEND.rows[state.selectedRow] ? state.selectedRow : -1;
          // A fold row has no sha (""): keep it by its row oid instead, found
          // after the reload through the fold index (resolveReselect).
          const keepFold = selRow>=0 && isFoldRow(selRow) ? BACKEND.oids[selRow] : null;
          const keepSha = selRow>=0 && !keepFold ? BACKEND.rows[selRow].sha : null;
          // The pinned "Uncommitted changes" row has no sha to re-locate by — its own
          // sentinel (-2) IS the identity, so just remember it was open and reopen it
          // after loadGraph() (which unconditionally resets state.selectedRow to -1)
          // instead of trying (and failing) to find it in BACKEND.rows below.
          const keepWorkdir = nextPreserveRow && state.selectedRow===-2;
          // Same streaming load openRepo() itself now uses (see
          // startGraphStream()'s own doc comment), but with keepRows: the old
          // rows stay up until the first batch, which is where the reset to the
          // empty BACKEND/selection (loadGraph(0)) now happens — see heldRows.
          // It used to run right here, blanking the canvas for the whole wait.
          // Re-selecting keepSha/keepWorkdir has to wait until the stream
          // actually finishes (the previously-selected commit might be deep in
          // history, not necessarily in the very first batch), so it's handed
          // to onGraphBatch() via pendingReselect instead of done inline here.
          // Set BEFORE the stream starts: its `done` can land before
          // startGraphStream()'s await returns. A coalesced second pass (Undo +
          // the file watcher both reloading) that finds the selection already
          // reset by the first pass's swap keeps that pass's pending reselect.
          // An {oid} reselect (goToOid into a fold / expandFold) is a
          // deliberate target, not a stale selection: it wins over both.
          if(!(pendingReselect && pendingReselect.oid)){
            if(keepFold) pendingReselect = {oid:keepFold, after:graphRequestSeq, fold:true};
            else if(keepSha||keepWorkdir) pendingReselect = keepSha ? {sha:keepSha} : {workdir:true};
            else if(!nextPreserveRow) pendingReselect = null;
          }
          await startGraphStream(CUR_REPO, true);
          await sidebarCtrl.refresh(CUR_REPO); await Safety.refresh();
        }
      }catch(e){ Tama.warn(t("legacy.reload_failed",{error:e})); console.error(e); }
      if(!reloadGraphPending) break;
      reloadGraphPending=false;
      nextPreserveRow=reloadGraphPendingPreserveRow;
      reloadGraphPendingPreserveRow=false;
      nextForceFull=reloadGraphPendingForceFull;
      reloadGraphPendingForceFull=false;
    }
  } finally {
    reloadGraphBusy=false;
  }
}
// Sidebar (refs tree + branch menu) is now a Svelte island (src/islands/sidebar).
// Topbar branch pill stays legacy-owned (a separate future migration) —
// sidebarCtrl.refresh() calls this after every list_refs fetch instead of
// touching #pillBranch/#pillAb itself, matching every island's convention of
// never reaching outside its own mount target.
// Multi-line hover detail for the branch pill (see the `.branch-pill[data-tip]`
// CSS override of the shared [data-tip] rule — that base rule is single-line/
// nowrap, built for the sidebar's narrow rows; this one wraps and sits below
// the topbar instead). Spells out what the bare "↑N·↓N" glyph shorthand
// actually means (ahead/behind WHAT), which the pill itself has no room for.
function branchPillTip(cur,curB){
  if(!cur) return "Detached HEAD — not on any branch";
  const up=curB&&typeof curB==="object"?curB.upstream:null;
  if(!up) return cur+"\nNo upstream branch configured";
  const a=(curB&&typeof curB==="object"&&curB.ahead)||0, be=(curB&&typeof curB==="object"&&curB.behind)||0;
  const line2=!a&&!be ? "Up to date with "+up
    : a&&!be ? a+" commit"+(a===1?"":"s")+" ahead of "+up
    : !a&&be ? be+" commit"+(be===1?"":"s")+" behind "+up
    : a+" commit"+(a===1?"":"s")+" ahead, "+be+" commit"+(be===1?"":"s")+" behind "+up;
  return cur+"\n"+line2;
}
function updateBranchPill(cur,locals){
  const pill=$("#pillBranch"), pillAb=$("#pillAb"), pillWrap=$(".branch-pill");
  if(!pill) return;
  const curB=cur&&locals.find(b=>(typeof b==="object"?b.name:b)===cur);
  pill.textContent=cur||"detached";
  const a=(curB&&typeof curB==="object"&&curB.ahead)||0, be=(curB&&typeof curB==="object"&&curB.behind)||0;
  if(pillAb){
    if(cur&&(a||be)) pillAb.innerHTML="<b>&#8593;"+a+"</b>&#183;<b>&#8595;"+be+"</b>";
    else pillAb.textContent="";
  }
  if(pillWrap) pillWrap.setAttribute("data-tip",branchPillTip(cur,curB));
  repoTabsCtrl.syncActiveBranch(CUR_REPO, cur, locals);
}
async function pickRepo(){
  if(!IN_TAURI||openRepoBusy) return;
  let dir=null;
  try{
    const d=window.__TAURI__.dialog;
    dir = (d&&d.open) ? await d.open({directory:true,title:"Open a Git repository"})
                      : await window.__TAURI__.core.invoke("plugin:dialog|open",{options:{directory:true,title:"Open a Git repository"}});
  }catch(e){ console.error(e); Tama.say(t("legacy.dialog_error",{error:e})); return; }
  if(dir){
    // openRepo() re-derives NAV_STACK from git's superproject chain and refreshes
    // the nav strip itself (see its body), so picking a brand-new repo just works:
    // an unrelated top-level repo detects no parent (empty chain, strip hides),
    // and — nicely — picking a submodule FOLDER directly detects its parent +
    // siblings automatically, exactly like navigating into it in-app would.
    await openRepo(typeof dir==="string"?dir:(dir.path||String(dir)));
  }
}
function bootEmpty(){
  // Cache the repo being closed before we drop it, so reopening it is instant too
  // (a no-op at cold boot, where there's no repo/BACKEND to cache).
  cacheCurrentGraph();
  BACKEND=null;
  CUR_REPO=null;
  // Invalidates any still-in-flight "graph-batch" stream for whatever repo
  // was just closed — unlike switching TO another repo (which naturally
  // supersedes the old generation via startGraphStream()'s own NEW
  // load_graph call), closing has no such follow-up call to piggyback on, so
  // this locally forces onGraphBatch()'s own generation check to fail for
  // any batch that arrives afterward instead of silently repopulating a
  // "closed" repo's rows into the just-reset empty state below. -1 can never
  // match a real backend-issued generation (GraphLoadState's counter starts
  // at 1 and only ever increases).
  graphGeneration=-1;
  pendingReselect=null; pendingAnchor=null;
  dropHeldRows();
  Safety.snaps=[]; Safety.updateBadge();
  if(IN_TAURI) tinvoke("unwatch_repo").catch(e=>console.error("unwatch_repo",e));
  sidebarCtrl.reset();
  submoduleNavCtrl.reset(); // collapse the submodule-nav strip — no repo, nothing to navigate
  G={N:0,commitLane:[],commitColor:[],isMerge:[],gapStart:[0],gapTop:[],gapBot:[],gapColor:[],refs:[],snapRows:[],snapTs:{}};
  state.selectedRow=-1; state.hoverRow=-1; state.scrollTop=state.scrollTarget=0; state.panX=state.panTarget=0;
  bisectDrawerCtrl.clearLocalMarks();
  workdirCtrl.deselect(); // no repo open -> the pinned row can't be selected either
  recomputeLayout(); positionTicks();
  detailCtrl.showEmpty();
  // Was never touched here, only correct by accident: this function used to
  // run exactly once, at cold boot, before openRepo() had ever set these away
  // from their static HTML placeholders. Now that closeRepo() (below) can
  // call it AFTER a repo was open, leaving these alone would keep showing the
  // just-closed repo's name and branch as if it were still open.
  const bp=$(".branch-pill"); if(bp) bp.style.display="none";
  dirty=true;
  Tama.set("greeting"); // cold boot AND "Close Repository" both land here — a wave either way
}
// "Close Repository" (File menu) — without this, the ONLY way back to the
// empty/default state was quitting the app outright; bootEmpty() existed
// but nothing after cold boot ever called it again. Cancels the same
// long-running, repo-tied ops openRepo() cancels before switching away, and
// clears NAV_STACK exactly like pickRepo() does when it opens something
// unrelated to whatever submodule chain the user was in (bootEmpty() already
// reset the submodule-nav strip that renders the breadcrumb).
async function closeRepo(){
  if(!IN_TAURI||!CUR_REPO) return;
  const closedPath=CUR_REPO;
  // #39: this window no longer shows a repo — drop its focus-registry entry so
  // `gitcat <that repo>` opens fresh rather than focusing an empty window.
  void commands.clearOpenRepo();
  await bisectCtrl.cancelIfRunning();
  bootEmpty();
  NAV_STACK.length=0;
  await repoTabsCtrl.onRepoClosed(closedPath);
}

// Persisted settings (Settings modal, src/islands/settings) — defaults match
// what this boot sequence used to hardcode, so an existing user with nothing
// saved yet sees no behavior change. cherryPickRecordOriginDefault itself is
// read fresh at cherry-pick time (see cherryPick() above), not seeded into
// any DOM element here — there's no longer a live per-pick checkbox to seed.
applyThemeMode(loadSettings().themeMode);
setGraphShowAllTags(loadSettings().showAllCommitTags);
setGraphLabelPriority(loadSettings().graphLabelPriority);
setGraphLabelLayout(loadSettings().graphLabelLayout);
applyDetailPlacement(loadSettings().detailPanelPlacement);
setTamaEnabled(loadSettings().tamaEnabled);
window.addEventListener("focus",checkSeason);
setInterval(checkSeason,3600000);
// PER-47: re-apply a persisted Tama skin at boot. Fire-and-forget + self-gates
// on IN_TAURI internally; if the skin's plugin was removed/disabled or its load
// fails, it stays silently on the built-in poses (a decorative skin is never
// worth a startup toast). Async, so the two static images below paint the
// built-ins first and repaintTamaSkin() swaps them once the skin resolves.
portrait($("#tamaNook"));
// A stop is a snapshot of a visible commit dot. Any graph replacement,
// scroll, pan or zoom invalidates it. Never walk the full history here.
installVisits($("#canvasWrap"), $("#tamaVisit"), manual => {
  if(!G?.N || state.drag || view.cssW<220 || view.cssH<125) return null;
  const graph=G, {scrollTop,panX}=state, {rowH}=layout, band=bandH();
  const first=Math.max(0,Math.ceil(scrollTop/rowH));
  const end=Math.min(G.N,Math.floor((scrollTop+view.cssH-band)/rowH));
  const visible=[];
  for(let r=first; r<end; r++){
    const x=laneX(G.commitLane[r]);
    if(!isFoldRow(r) && x>=10 && x<view.cssW-98) visible.push(r);
  }
  if(!visible.length) return null;
  const row=manual && visible.includes(state.selectedRow) ? state.selectedRow :
    visible[Math.floor(Math.random()*visible.length)];
  const x=laneX(G.commitLane[row]);
  return {
    x, y:(row+.5)*rowH-scrollTop+band, sha:hhex(row), subject:msgOf(row),
    current:()=>G===graph && !state.drag && state.scrollTop===scrollTop && state.panX===panX &&
      layout.rowH===rowH && bandH()===band && x===laneX(G.commitLane[row]),
  };
}, ()=>loadSettings().tamaVisits);

void applyPersistedTamaSkin().then(()=>{
  document.body.classList.toggle("tama-model", modelMode);
});
applyPersistedTamaMotion(); // PER-54: re-apply the persisted motion preset + pose overrides at boot
$("#dangerTamaImg").src=tamaPose("alarm"); $("#tamaCheerImg").src=tamaPose("happy");
// Window resize re-renders live (standard); the panel-divider drag is what
// avoids a live reflow — it moves only a guide line and commits the width once
// on release (see wireResizeHandle), so this observer fires just once per
// splitter drag rather than every frame.
new ResizeObserver(()=>resize()).observe(wrap);
resize();
if(IN_TAURI){
  // Multi-window (src-tauri/src/windows.rs): a window spawned via
  // spawn_new_window (Dashboard's "Open in New Window" row action) carries
  // its target repo as a `?repo=` query param on its own index.html URL —
  // read synchronously here, before ever choosing between openRepo() and
  // bootEmpty(), so a window that already knows its target repo never
  // flashes the empty hero state first. URLSearchParams.get() already
  // returns the fully percent-decoded value — no separate decodeURIComponent
  // needed (that would double-decode a path containing a literal '%').
  const params=new URLSearchParams(location.search);
  const initialRepo=params.get("repo");
  // `gitcat <path>` where <path> isn't a git repo: windows.rs validated the
  // launch argument and, rather than a `?repo=`, handed us `?repoError=<path>`.
  // Boot the empty hero (so the app is usable — pick a real folder) and name the
  // offending path, VS Code-style.
  const repoError=params.get("repoError");
  // Diff pop-out (windows.rs's own `?commit=`, set by detail.svelte.ts's
  // popOutDiff via open_diff_in_new_window) — DIFF_ONLY_WINDOW (env.ts) is
  // this SAME repo+commit pair; a window booted this way shows nothing BUT
  // that one commit's diff (index.html's own `.diff-only` CSS hides the
  // topbar/sidebar/graph entirely — see its own comment), so it skips
  // openRepo()'s whole repo-wide graph stream/sidebar-refresh/NAV_STACK
  // dance in favor of loading exactly the one commit it exists to show.
  // expandDiff() runs synchronously right after — selectBySha sets
  // `detailCtrl.commit` before its first await, so it's already truthy by
  // the time expandDiff's own `if (!this.commit) return` guard runs.
  const initialCommit=params.get("commit");
  // openRepo() derives NAV_STACK + refreshes the submodule-nav strip itself, so a
  // repo opened by deep-link that happens to be a submodule shows its context too.
  // On failure (e.g. the repo became inaccessible between the launch-time check
  // and now) fall back to the empty hero rather than a stranded blank frame.
  if(initialRepo && initialCommit){
    document.body.classList.add("diff-only");
    void detailCtrl.selectBySha(initialRepo, initialCommit);
    detailCtrl.expandDiff();
  }
  else {
    // `?solo=1` (windows.rs window_url): a window spawned for ONE repo — a tab
    // dragged out of another window, or "Open in New Window". It starts with
    // just that tab and leaves the saved tab set alone (see repoTabsCtrl.solo).
    const restored=repoTabsCtrl.restoreFromStorage({solo:Boolean(initialRepo)&&params.get("solo")==="1"});
    if(initialRepo){
      openRepo(initialRepo).then(ok=>{ if(!ok) bootEmpty(); });
    }
    else if(repoError){
      bootEmpty(); Tama.warn(t("legacy.not_a_repo",{repo:repoError}), 6000);
    }
    else if(restored.dashboardActive){
      bootEmpty();
      repoTabsCtrl.selectDashboard();
    }
    else if(restored.activePath){
      const savedPath=restored.activePath;
      openRepo(savedPath).then(ok=>{
        if(!ok){ repoTabsCtrl.dropTab(savedPath); bootEmpty(); repoTabsCtrl.selectDashboard(); }
      });
    }
    else { bootEmpty(); }
  }
}
else { repoTabsCtrl.restoreFromStorage(); loadGraph(10000); }          // plain browser (design mode): synthetic demo data
requestAnimationFrame(tick);
if(!IN_TAURI) setTimeout(()=>{Tama.event("snapshot.surfaced");Tama.say(t("legacy.safety_armed"),4200);},800);

/* ============================================================
   13) ⌘K COMMAND PALETTE — now a Svelte island (src/islands/cmdk).
   ============================================================ */
const cmdHint=$(".cmd-hint"); if(cmdHint) cmdHint.addEventListener("click",()=>cmdkCtrl.show());

/* ============================================================
   i18n — the top-bar/loading/help chrome lives as static markup in
   index.html (not a Svelte island), so its translations are carried on
   data-i18n* attributes and applied imperatively here: data-i18n sets
   textContent, -html sets innerHTML (for prose with inline <b>/<kbd>),
   -title/-ph/-aria set the matching attribute. Applied once at boot and
   re-applied on every language switch (islands re-render themselves via t()).
   ============================================================ */
function applyStaticI18n(root=document){
  // A translation key is only ever a plain "namespace.key" identifier. Validate
  // the attribute value against that allowlist before use: these keys are
  // authored by us in index.html (never user input) and t() only ever returns
  // compile-time dictionary strings, but gating on the pattern also severs the
  // DOM-attribute -> innerHTML data flow CodeQL flags as js/xss-through-dom on
  // the -html branch, and refuses anything that couldn't be a real key anyway.
  const KEY_RE=/^[a-z0-9_.]+$/i;
  const key=(el,attr)=>{ const k=el.getAttribute(attr); return k&&KEY_RE.test(k)?k:null; };
  root.querySelectorAll("[data-i18n]").forEach(el=>{ const k=key(el,"data-i18n"); if(k!==null) el.textContent=t(k); });
  root.querySelectorAll("[data-i18n-html]").forEach(el=>{ const k=key(el,"data-i18n-html"); if(k!==null) el.innerHTML=t(k); });
  root.querySelectorAll("[data-i18n-title]").forEach(el=>{ const k=key(el,"data-i18n-title"); if(k!==null) el.title=t(k); });
  root.querySelectorAll("[data-i18n-ph]").forEach(el=>{ const k=key(el,"data-i18n-ph"); if(k!==null) el.setAttribute("placeholder",t(k)); });
  root.querySelectorAll("[data-i18n-aria]").forEach(el=>{ const k=key(el,"data-i18n-aria"); if(k!==null) el.setAttribute("aria-label",t(k)); });
  // A bare shortcut badge (<kbd data-shortcut="palette">) has no copy to
  // translate, only a key to spell per platform: "⌘K" on macOS, "Ctrl+K"
  // elsewhere. Same table the i18n `{paletteKey}` placeholders read.
  const keys=shortcutParams();
  root.querySelectorAll("[data-shortcut]").forEach(el=>{ const v=keys[`${el.getAttribute("data-shortcut")}Key`]; if(v) el.textContent=v; });
}
applyStaticI18n();

// The native OS menu (macOS app menu / Win-Linux menu bar) is built in Rust
// with English defaults at startup (src-tauri/src/menu.rs). Push the current
// locale's labels so Rust rebuilds it translated — keyed by menu-item id, with
// `sub.*` for submenu titles; predefined items (Cut/Copy/Paste/Quit/…) are left
// to the OS. Live-switch works; a restart also picks it up (the boot call below
// runs with the persisted locale), so the menu is never stuck in the old one.
function nativeMenuLabels(){
  return {
    "sub.file":t("menu.file"), "sub.repository":t("menu.repository"), "sub.edit":t("menu.edit"),
    "sub.view":t("menu.view"), "sub.tools":t("menu.tools"), "sub.window":t("menu.window"),
    "sub.help":t("menu.help"), "sub.search":t("menu.search"), "sub.history":t("menu.history"),
    "sub.patches":t("menu.patches"),
    "about":t("menu.about"), "open-repo":t("menu.open_repo"), "close-repo":t("menu.close_repo"),
    "new-branch":t("menu.new_branch"), "fetch":t("menu.fetch"), "pull":t("menu.pull"), "pull-from":t("menu.pull_from"),
    "push":t("menu.push"), "push-to":t("menu.push_to"), "refresh":t("menu.refresh"), "toggle-theme":t("menu.toggle_theme"),
    "cmdk":t("menu.cmdk"), "code-search":t("menu.code_search"), "pickaxe-search":t("menu.pickaxe_search"),
    "bisect":t("menu.bisect"), "reflog":t("menu.reflog"), "rerere":t("menu.rerere"),
    "plumbing":t("menu.plumbing"), "repo-summary":t("menu.repo_summary"),
    "dangling-recovery":t("menu.dangling_recovery"), "export-patches":t("menu.export_patches"),
    "apply-patch":t("menu.apply_patch"), "remotes":t("menu.remotes"), "repositories":t("menu.repositories"),
    "external-tools":t("menu.external_tools"), "plugins":t("menu.plugins"), "settings":t("menu.settings"),
    "repo-files":t("menu.repo_files"), "uncommitted-changes":t("menu.uncommitted_changes"),
    "pull-merge":t("menu.pull_merge"), "pull-rebase":t("menu.pull_rebase"),
    "open-terminal":t("menu.open_terminal"), "force-push-lease":t("menu.force_push_lease"),
    "force-push-override":t("menu.force_push_override"), "reset-head":t("menu.reset_head"),
    "filter-repo":t("menu.filter_repo"), "new-window":t("menu.new_window"),
    "open-github":t("menu.open_github"), "report-issue":t("menu.report_issue"),
    "check-for-updates":t("menu.check_updates"),
  };
}
function syncNativeMenu(){ if(!IN_TAURI) return; try{ tinvoke("set_app_menu",{labels:nativeMenuLabels()}); }catch(e){ console.error("set_app_menu failed",e); } }
// Boot: Rust already drew the English menu, so only push if the locale differs.
if(locale()!=="en") syncNativeMenu();

// Live language switch (即时生效): the canvas text is drawn, not DOM, and these
// chrome nodes aren't reactive — so on a switch re-apply the attributes, invalidate the scroll-blit buffer, force a full
// repaint, and rebuild the native menu. Islands wired through t() re-render on
// their own.
i18nEvents.addEventListener("change",()=>{
  applyStaticI18n();
  bufferValid=false; dirty=true;
  syncNativeMenu();
});

function requestRedraw(){ dirty=true; }
export { reloadGraph, cheer, highlight, resolveLang, registerPluginLanguages, Tama, TAMA_IMG, requestRedraw,
  G, BACKEND, state, layout, view, cv, clampScroll, select, deselect, selectWorkdir, goToUncommitted, goToHead, goToOid, goToRefLabel, openHelpPage, toggleFocusMode, toggleSidebar, toggleDetailPanel, hhex, msgOf, AUTHORS,
  fakeAgo, relTime, absTime, pickRepo, closeRepo, armDanger, updateBranchPill,
  openRepo, doFetch, doPull, doPullFrom, doPush, doPushTo, bandH, applyThemeMode, setGraphShowAllTags, setGraphLabelPriority, setGraphLabelLayout, applyDetailPlacement, setTamaEnabled, onGraphBatch,
  // submodule navigation (see the "12a) SUBMODULE NAVIGATION STACK" section
  // above for the full design) — enterSubmodule/navigateToRepo are hoisted
  // `function` declarations, so no TDZ risk (same reasoning as
  // select/openRepo above). NAV_STACK itself is already exported directly at
  // its declaration above (`export let NAV_STACK`), same as CUR_REPO — not
  // re-listed here, that would be a duplicate export.
  enterSubmodule, navigateToRepo,
  // Keyboard openers for surfaces that were pointer-only (see #144).
  openCommitMenuForSelectedRow, expandSidebar,
  // Fold rows (focus-pinned mode) — see folds.ts and the "Fold rows" block.
  isFoldRow, foldAt, expandFold, collapseAllFolds };
