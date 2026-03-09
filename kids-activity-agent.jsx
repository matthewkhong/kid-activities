import { useState, useCallback, useEffect, useRef } from "react";

const STORAGE_KEY    = "kids-sched-v3";
const ACTIVITIES_KEY = "kids-acts-v3";

const CATEGORY_META = {
  Library:       { bg: "#FFFBEB", pill: "#FEF3C7", text: "#92400E", border: "#FDE68A", icon: "📚" },
  Park:          { bg: "#F0FDF4", pill: "#DCFCE7", text: "#166534", border: "#86EFAC", icon: "🌳" },
  Class:         { bg: "#EFF6FF", pill: "#DBEAFE", text: "#1E40AF", border: "#93C5FD", icon: "🎨" },
  Museum:        { bg: "#FAF5FF", pill: "#EDE9FE", text: "#5B21B6", border: "#C4B5FD", icon: "🏛️" },
  "Indoor Play": { bg: "#FFF1F2", pill: "#FFE4E6", text: "#9F1239", border: "#FDA4AF", icon: "🎪" },
  Community:     { bg: "#F0FDFA", pill: "#CCFBF1", text: "#115E59", border: "#5EEAD4", icon: "🏘️" },
  Other:         { bg: "#F9FAFB", pill: "#F3F4F6", text: "#374151", border: "#D1D5DB", icon: "⭐" },
};

// ── Google Calendar URL ───────────────────────────────────────────────────────
function buildGCalUrl(act) {
  const pad = n => String(n).padStart(2, "0");
  const fmt = (date, time) => {
    const d = new Date(`${date}T${time || "10:00"}:00`);
    return `${d.getFullYear()}${pad(d.getMonth()+1)}${pad(d.getDate())}T${pad(d.getHours())}${pad(d.getMinutes())}00`;
  };
  const date = act.date || new Date().toISOString().split("T")[0];
  const start = fmt(date, act.startTime || "10:00");
  const end   = fmt(date, act.endTime   || "11:00");
  const details = [
    act.description,
    act.ageRange ? `Age range: ${act.ageRange}` : "",
    act.sourceUrl ? `More info: ${act.sourceUrl}` : "",
  ].filter(Boolean).join("\n\n");
  const p = new URLSearchParams({
    action: "TEMPLATE",
    text: `👶 ${act.title}`,
    dates: `${start}/${end}`,
    details,
    location: act.location || "",
  });
  return `https://calendar.google.com/calendar/render?${p}`;
}

// ── Schedule helpers ──────────────────────────────────────────────────────────
function getNextRuns() {
  const now = new Date(), out = [];
  for (let i = 0; i < 14 && out.length < 2; i++) {
    const d = new Date(now);
    d.setDate(now.getDate() + i);
    if (d.getDay() === 1 || d.getDay() === 5) {
      const r = new Date(d); r.setHours(8,0,0,0);
      if (r > now) out.push(r);
    }
  }
  return out;
}
const msUntil = t => Math.max(0, new Date(t) - new Date());
function fmtCountdown(ms) {
  if (ms <= 0) return "running now";
  const s = Math.floor(ms/1000), d = Math.floor(s/86400),
        h = Math.floor((s%86400)/3600), m = Math.floor((s%3600)/60), sc = s%60;
  return d > 0 ? `${d}d ${h}h ${m}m` : `${h}h ${m}m ${sc}s`;
}
function fmtDate(ds) {
  if (!ds) return "";
  return new Date(ds+"T12:00:00").toLocaleDateString("en-US",{weekday:"short",month:"short",day:"numeric"});
}

// ── Parse ────────────────────────────────────────────────────────────────────
function parseActivities(text) {
  if (!text?.trim()) return [];
  const clean = text.replace(/```json\s*/gi,"").replace(/```\s*/g,"").trim();
  try { const p=JSON.parse(clean); return Array.isArray(p)?p:(p.activities||[]); } catch {}
  const m = clean.match(/\{[\s\S]*\}/);
  if (m) { try { return JSON.parse(m[0]).activities||[]; } catch {} }
  const a = clean.match(/\[[\s\S]*\]/);
  if (a) { try { return JSON.parse(a[0]); } catch {} }
  return [];
}

// ── Agentic search — correct web_search_20250305 handling ────────────────────
// The web_search tool is server-side: when stop_reason==="tool_use" we must
// pass the assistant turn (with tool_use blocks) back verbatim and add a user
// turn containing tool_result blocks. The search results are embedded inside
// the tool_use block's content by the server — we relay them as-is.
async function agentSearch(onStatus, onPartial) {
  const today = new Date().toISOString().split("T")[0];
  const userMsg = `Find kid-friendly activities (ages 3+) in Palo Alto and Mountain View, CA starting from ${today}. Use web_search to find real current events and programs, then respond with ONLY a JSON object — no markdown, no explanation.`;

  let messages = [{ role: "user", content: userMsg }];

  for (let pass = 1; pass <= 10; pass++) {
    onStatus(`Searching the web… (pass ${pass})`);

    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "claude-sonnet-4-20250514",
        max_tokens: 4000,
        system: `You are a family activity planner. Search the web for kid-friendly activities (ages 3+) in Palo Alto and Mountain View, CA. After searching, return ONLY valid JSON — no markdown, no code fences, no preamble:
{
  "activities": [
    {
      "title": "Activity name",
      "location": "Venue, full address",
      "date": "YYYY-MM-DD",
      "startTime": "HH:MM",
      "endTime": "HH:MM",
      "description": "What it is, age range, cost, registration info",
      "ageRange": "Ages 3-X or All ages",
      "city": "Palo Alto or Mountain View",
      "category": "Library | Park | Class | Museum | Indoor Play | Community | Other",
      "sourceUrl": "https://... or empty string"
    }
  ]
}
Find 6-10 activities in the next 2-4 weeks. Today is ${new Date().toLocaleDateString("en-US",{weekday:"long",year:"numeric",month:"long",day:"numeric"})}.`,
        tools: [{ type: "web_search_20250305", name: "web_search" }],
        messages,
      }),
    });

    if (!res.ok) {
      const body = await res.text().catch(()=>"");
      throw new Error(`API error ${res.status}: ${body.slice(0,300)}`);
    }

    const data = await res.json();
    if (data.error) throw new Error(data.error.message || JSON.stringify(data.error));

    const content = data.content || [];
    const stopReason = data.stop_reason;

    if (stopReason === "end_turn") {
      const text = content.filter(b=>b.type==="text").map(b=>b.text).join("\n");
      const acts = parseActivities(text);
      if (acts.length) onPartial(acts);
      return text;
    }

    if (stopReason === "tool_use") {
      // Build tool_result blocks from what the server returned in tool_use content
      const toolResultBlocks = content
        .filter(b => b.type === "tool_use")
        .map(b => ({
          type: "tool_result",
          tool_use_id: b.id,
          // The server-side web_search tool returns results in b.content
          // We pass them back so the model can read them
          content: Array.isArray(b.content)
            ? b.content
            : (typeof b.content === "string" ? b.content : ""),
        }));

      messages = [
        ...messages,
        { role: "assistant", content },
        { role: "user", content: toolResultBlocks },
      ];
      continue;
    }

    // Any other stop reason — grab whatever text we have
    const text = content.filter(b=>b.type==="text").map(b=>b.text).join("\n");
    if (text) { const acts = parseActivities(text); if (acts.length) onPartial(acts); }
    return text;
  }
  return "";
}

// ── Components ────────────────────────────────────────────────────────────────
function ActivityCard({ activity, index }) {
  const meta = CATEGORY_META[activity.category] || CATEGORY_META.Other;
  const gcalUrl = buildGCalUrl(activity);
  const [copied, setCopied] = useState(false);

  return (
    <div style={{
      background: meta.bg, borderRadius: 16, border: `1.5px solid ${meta.border}`,
      overflow: "hidden", boxShadow: "0 2px 8px rgba(0,0,0,.06)",
      transition: "transform .2s, box-shadow .2s", display: "flex", flexDirection: "column",
      animation: "cardIn .4s ease both", animationDelay: `${Math.min(index*50,400)}ms`,
    }}
      onMouseEnter={e=>{e.currentTarget.style.transform="translateY(-4px)";e.currentTarget.style.boxShadow="0 12px 28px rgba(0,0,0,.1)";}}
      onMouseLeave={e=>{e.currentTarget.style.transform="";e.currentTarget.style.boxShadow="0 2px 8px rgba(0,0,0,.06)";}}
    >
      {/* Category strip */}
      <div style={{padding:"10px 14px 8px", display:"flex", justifyContent:"space-between", alignItems:"center"}}>
        <span style={{background:meta.pill, color:meta.text, borderRadius:20, padding:"2px 10px", fontSize:11, fontWeight:800, letterSpacing:.5, textTransform:"uppercase"}}>
          {meta.icon} {activity.category}
        </span>
        <span style={{fontSize:11, fontWeight:700, color:meta.text, opacity:.7}}>{activity.city}</span>
      </div>

      <div style={{padding:"0 14px 14px", flex:1, display:"flex", flexDirection:"column", gap:7}}>
        <h3 style={{margin:0, fontSize:15, fontWeight:800, color:"#111827", lineHeight:1.35}}>{activity.title}</h3>

        <div style={{display:"flex", gap:12, flexWrap:"wrap"}}>
          {activity.date && (
            <span style={{fontSize:12, color:"#4B5563"}}>
              📅 <strong>{fmtDate(activity.date)}</strong>
              {activity.startTime && ` · ${activity.startTime}${activity.endTime?`–${activity.endTime}`:""}`}
            </span>
          )}
          {activity.ageRange && <span style={{fontSize:12, color:"#4B5563"}}>👶 {activity.ageRange}</span>}
        </div>

        <div style={{fontSize:12, color:"#374151", display:"flex", gap:5}}>
          <span>📍</span><span style={{lineHeight:1.45}}>{activity.location}</span>
        </div>

        <p style={{margin:0, fontSize:12, color:"#6B7280", lineHeight:1.6, flex:1}}>{activity.description}</p>

        {activity.sourceUrl && (
          <a href={activity.sourceUrl} target="_blank" rel="noopener noreferrer"
            style={{fontSize:12, color:"#2563EB", textDecoration:"none", display:"inline-flex", alignItems:"center", gap:4}}
            onMouseEnter={e=>e.currentTarget.style.textDecoration="underline"}
            onMouseLeave={e=>e.currentTarget.style.textDecoration="none"}
          >🔗 View event details ↗</a>
        )}

        {/* Calendar buttons */}
        <div style={{display:"flex", gap:8, marginTop:6}}>
          <a
            href={gcalUrl} target="_blank" rel="noopener noreferrer"
            style={{
              flex:1, background:"#1a73e8", color:"white", borderRadius:10,
              padding:"10px 0", fontSize:13, fontWeight:700, textDecoration:"none",
              display:"flex", alignItems:"center", justifyContent:"center", gap:6,
              transition:"background .15s",
            }}
            onMouseEnter={e=>e.currentTarget.style.background="#1557b0"}
            onMouseLeave={e=>e.currentTarget.style.background="#1a73e8"}
          >
            <CalIcon /> Add to Google Calendar
          </a>
          <button
            onClick={()=>{ navigator.clipboard?.writeText(gcalUrl); setCopied(true); setTimeout(()=>setCopied(false),2000); }}
            title="Copy Google Calendar link"
            style={{
              background: copied?"#D1FAE5":"white", color: copied?"#065F46":"#374151",
              border:`1.5px solid ${copied?"#6EE7B7":"#D1D5DB"}`, borderRadius:10,
              padding:"10px 13px", fontSize:13, fontWeight:700, cursor:"pointer",
              flexShrink:0, transition:"all .15s", display:"flex", alignItems:"center",
            }}
          >{copied?"✓":"🔗"}</button>
        </div>
      </div>
    </div>
  );
}

function CalIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none">
      <rect x="3" y="4" width="18" height="18" rx="2" stroke="white" strokeWidth="2"/>
      <line x1="3" y1="9" x2="21" y2="9" stroke="white" strokeWidth="2"/>
      <line x1="8" y1="2" x2="8" y2="6" stroke="white" strokeWidth="2" strokeLinecap="round"/>
      <line x1="16" y1="2" x2="16" y2="6" stroke="white" strokeWidth="2" strokeLinecap="round"/>
    </svg>
  );
}

function SchedulePanel({ enabled, nextRuns, countdown, onToggle, lastRun, totalSynced }) {
  return (
    <div style={{background:"white", borderRadius:16, border:"1.5px solid #E5E7EB", padding:"18px 20px", marginBottom:20, boxShadow:"0 1px 6px rgba(0,0,0,.05)"}}>
      <div style={{display:"flex", justifyContent:"space-between", alignItems:"flex-start", flexWrap:"wrap", gap:12}}>
        <div style={{flex:1, minWidth:220}}>
          <div style={{display:"flex", alignItems:"center", gap:8, marginBottom:5}}>
            <div style={{width:9, height:9, borderRadius:"50%", background:enabled?"#22C55E":"#D1D5DB", boxShadow:enabled?"0 0 0 3px rgba(34,197,94,.2)":"none"}}/>
            <span style={{fontWeight:800, fontSize:14, color:"#111827"}}>
              Auto-Schedule — <span style={{color:enabled?"#16A34A":"#9CA3AF"}}>{enabled?"Active":"Paused"}</span>
            </span>
          </div>
          <p style={{margin:"0 0 4px", fontSize:13, color:"#6B7280"}}>
            Runs every <strong>Monday</strong> &amp; <strong>Friday</strong> at 8:00 AM — finds new activities and opens Google Calendar to add them.
          </p>
          {lastRun && <p style={{margin:0, fontSize:11, color:"#9CA3AF"}}>Last run: {new Date(lastRun).toLocaleString()} · {totalSynced} events synced</p>}
        </div>
        <button onClick={onToggle} style={{background:enabled?"#FEE2E2":"#DCFCE7", color:enabled?"#DC2626":"#16A34A", border:"none", borderRadius:10, padding:"9px 18px", fontWeight:800, fontSize:13, cursor:"pointer", flexShrink:0}}>
          {enabled?"⏸ Pause":"▶ Enable"}
        </button>
      </div>
      {enabled && nextRuns.length>0 && (
        <div style={{marginTop:12, display:"flex", gap:10, flexWrap:"wrap"}}>
          {nextRuns.map((r,i)=>(
            <div key={i} style={{background:i===0?"#EFF6FF":"#F9FAFB", border:`1px solid ${i===0?"#BFDBFE":"#E5E7EB"}`, borderRadius:10, padding:"7px 14px"}}>
              <div style={{fontSize:10, fontWeight:800, color:i===0?"#1D4ED8":"#6B7280", textTransform:"uppercase", letterSpacing:.6}}>{i===0?"Next Run":"Then"}</div>
              <div style={{fontSize:13, fontWeight:700, color:"#111827"}}>{r.toLocaleDateString("en-US",{weekday:"long",month:"short",day:"numeric"})} · 8:00 AM</div>
              {i===0 && <div style={{fontSize:11, color:"#6B7280", marginTop:1}}>⏱ {countdown}</div>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function SearchProgress({ steps }) {
  return (
    <div style={{background:"white", borderRadius:14, border:"1.5px solid #BFDBFE", padding:"14px 18px", marginBottom:16}}>
      <div style={{fontWeight:800, fontSize:13, color:"#1D4ED8", marginBottom:8, display:"flex", alignItems:"center", gap:8}}>
        <span style={{display:"inline-block", animation:"spin 1s linear infinite"}}>⟳</span>
        Searching for activities…
      </div>
      <div style={{display:"flex", flexDirection:"column", gap:4}}>
        {steps.map((s,i)=>(
          <div key={i} style={{fontSize:12, color:i===steps.length-1?"#1D4ED8":"#9CA3AF", display:"flex", gap:8}}>
            <span>{i===steps.length-1?"→":"✓"}</span><span>{s}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

// ── Main App ──────────────────────────────────────────────────────────────────
export default function KidsActivityAgent() {
  const [activities, setActivities]     = useState([]);
  const [loading, setLoading]           = useState(false);
  const [searchSteps, setSearchSteps]   = useState([]);
  const [error, setError]               = useState("");
  const [searched, setSearched]         = useState(false);
  const [filter, setFilter]             = useState("All");
  const [cityFilter, setCityFilter]     = useState("All");
  const [scheduleEnabled, setScheduleEnabled] = useState(true);
  const [nextRuns, setNextRuns]         = useState([]);
  const [countdown, setCountdown]       = useState("");
  const [lastRun, setLastRun]           = useState(null);
  const [totalSynced, setTotalSynced]   = useState(0);
  const [syncLog, setSyncLog]           = useState([]);
  const schedulerRef = useRef(null);

  // ── Storage ───────────────────────────────────────────────────────────────
  const loadState = useCallback(async () => {
    try {
      const r = await window.storage.get(STORAGE_KEY);
      if (r) {
        const s = JSON.parse(r.value);
        if (s.enabled!==undefined) setScheduleEnabled(s.enabled);
        if (s.lastRun) setLastRun(s.lastRun);
        if (s.totalSynced) setTotalSynced(s.totalSynced);
        if (s.syncLog) setSyncLog(s.syncLog);
      }
    } catch {}
    try {
      const r = await window.storage.get(ACTIVITIES_KEY);
      if (r) { setActivities(JSON.parse(r.value)); setSearched(true); }
    } catch {}
  }, []);

  const persist = useCallback(async (patch) => {
    try {
      let cur={};
      try { const r=await window.storage.get(STORAGE_KEY); if(r) cur=JSON.parse(r.value); } catch {}
      await window.storage.set(STORAGE_KEY, JSON.stringify({...cur,...patch}));
    } catch {}
  }, []);

  // ── Search ────────────────────────────────────────────────────────────────
  const runSearch = useCallback(async ({ autoCalendar=false }={}) => {
    setLoading(true); setError(""); setSearched(true); setSearchSteps([]); setActivities([]);
    const addStep = s => setSearchSteps(prev=>[...prev,s]);
    try {
      addStep("Starting agent search for Palo Alto & Mountain View…");
      const text = await agentSearch(
        step => addStep(step),
        partial => setActivities(partial)   // show results as they arrive
      );
      addStep("Parsing activity list…");
      const found = parseActivities(text);
      if (!found.length) throw new Error("No activities found in the response. The search may have returned an unexpected format — please try again.");
      setActivities(found);
      addStep(`✅ Found ${found.length} activities!`);
      try { await window.storage.set(ACTIVITIES_KEY, JSON.stringify(found)); } catch {}

      const now = new Date().toISOString();
      const logEntry = { time:now, found:found.length, added:0 };
      setLastRun(now);
      setSyncLog(prev=>{
        const next=[logEntry,...prev].slice(0,10);
        persist({lastRun:now, totalSynced, syncLog:next});
        return next;
      });
    } catch(err) {
      setError(err.message);
      setSearchSteps([]);
    } finally { setLoading(false); }
  }, [persist, totalSynced]);

  // ── Scheduler ─────────────────────────────────────────────────────────────
  const scheduleNext = useCallback(() => {
    if (schedulerRef.current) clearTimeout(schedulerRef.current);
    if (!scheduleEnabled) return;
    const runs = getNextRuns();
    if (!runs.length) return;
    schedulerRef.current = setTimeout(() => {
      runSearch({ autoCalendar: true });
      setTimeout(scheduleNext, 2000);
    }, msUntil(runs[0]));
  }, [scheduleEnabled, runSearch]);

  // ── Countdown ─────────────────────────────────────────────────────────────
  useEffect(() => {
    const tick = () => { const r=getNextRuns(); setNextRuns(r); if(r[0]) setCountdown(fmtCountdown(msUntil(r[0]))); };
    tick(); const id=setInterval(tick,1000); return ()=>clearInterval(id);
  }, []);

  useEffect(()=>{ loadState(); },[loadState]);
  useEffect(()=>{
    scheduleNext();
    return ()=>{ if(schedulerRef.current) clearTimeout(schedulerRef.current); };
  },[scheduleNext]);
  useEffect(()=>{ persist({enabled:scheduleEnabled}); },[scheduleEnabled,persist]);

  // ── Filters ───────────────────────────────────────────────────────────────
  const categories = ["All",...new Set(activities.map(a=>a.category).filter(Boolean))];
  const CITIES = ["All","Palo Alto","Mountain View"];
  const filtered = activities.filter(a =>
    (filter==="All"||a.category===filter) && (cityFilter==="All"||a.city===cityFilter)
  );

  return (
    <div style={{minHeight:"100vh", background:"linear-gradient(160deg,#F0F4FF 0%,#FEF9F0 55%,#F0FFF6 100%)", fontFamily:"'Nunito','Segoe UI',system-ui,sans-serif", paddingBottom:60}}>
      <style>{`
        @keyframes spin   { to { transform:rotate(360deg); } }
        @keyframes cardIn { from{opacity:0;transform:translateY(14px)} to{opacity:1;transform:translateY(0)} }
        @keyframes fadeUp { from{opacity:0;transform:translateY(8px)} to{opacity:1;transform:translateY(0)} }
        @keyframes shimmer{ 0%,100%{opacity:.4} 50%{opacity:.65} }
        *{box-sizing:border-box;}
      `}</style>

      {/* Header */}
      <div style={{background:"linear-gradient(135deg,#3B5BDB 0%,#6741D9 55%,#AE3EC9 100%)", padding:"38px 24px 30px", textAlign:"center", position:"relative", overflow:"hidden"}}>
        <div style={{position:"absolute",inset:0, backgroundImage:"radial-gradient(rgba(255,255,255,.09) 1px,transparent 1px)", backgroundSize:"24px 24px"}}/>
        <div style={{position:"relative"}}>
          <div style={{fontSize:46, marginBottom:6}}>🧒🌈</div>
          <h1 style={{margin:"0 0 4px", fontSize:"clamp(22px,5vw,30px)", fontWeight:900, color:"white", letterSpacing:-.5}}>Kids Activity Agent</h1>
          <p style={{margin:"0 0 22px", color:"rgba(255,255,255,.8)", fontSize:14}}>
            Palo Alto &amp; Mountain View · Ages 3+ · Direct Google Calendar links
          </p>
          <button
            onClick={()=>runSearch()}
            disabled={loading}
            style={{background:"white", color:"#3B5BDB", border:"none", borderRadius:50, padding:"13px 34px", fontSize:15, fontWeight:800, cursor:loading?"not-allowed":"pointer", boxShadow:"0 4px 16px rgba(0,0,0,.2)", opacity:loading?.65:1, display:"inline-flex", alignItems:"center", gap:8}}
          >
            {loading
              ? <><span style={{display:"inline-block",animation:"spin 1s linear infinite"}}>⟳</span> Searching…</>
              : searched ? "🔄 Search Again" : "🔍 Find Activities"}
          </button>
        </div>
      </div>

      {/* Body */}
      <div style={{maxWidth:980, margin:"0 auto", padding:"22px 16px 0"}}>

        <SchedulePanel
          enabled={scheduleEnabled} nextRuns={nextRuns} countdown={countdown}
          onToggle={()=>setScheduleEnabled(v=>!v)}
          lastRun={lastRun} totalSynced={totalSynced}
        />

        {loading && searchSteps.length>0 && <SearchProgress steps={searchSteps}/>}

        {error && (
          <div style={{background:"#FEF2F2", border:"1px solid #FECACA", borderRadius:12, padding:"12px 16px", marginBottom:16, fontSize:13, color:"#B91C1C", fontWeight:600}}>
            ⚠️ {error}
          </div>
        )}

        {syncLog.length>0 && (
          <details style={{marginBottom:16}}>
            <summary style={{cursor:"pointer", fontSize:12, color:"#9CA3AF", fontWeight:700, userSelect:"none", padding:"3px 0"}}>
              🕐 Schedule history ({syncLog.length} run{syncLog.length!==1?"s":""})
            </summary>
            <div style={{marginTop:8, display:"flex", flexDirection:"column", gap:4}}>
              {syncLog.map((l,i)=>(
                <div key={i} style={{background:"white", border:"1px solid #E5E7EB", borderRadius:8, padding:"7px 12px", fontSize:12, color:"#374151", display:"flex", justifyContent:"space-between", flexWrap:"wrap", gap:6}}>
                  <span>📅 {new Date(l.time).toLocaleString()}</span>
                  <span style={{color:"#6B7280"}}>Found {l.found}</span>
                </div>
              ))}
            </div>
          </details>
        )}

        {/* Skeletons while loading and no partial results yet */}
        {loading && activities.length===0 && (
          <div style={{display:"grid", gridTemplateColumns:"repeat(auto-fill,minmax(290px,1fr))", gap:14}}>
            {[1,2,3,4,5,6].map(i=>(
              <div key={i} style={{background:"white", borderRadius:16, height:240, animation:`shimmer ${1.3+i*.1}s ease-in-out infinite`}}/>
            ))}
          </div>
        )}

        {/* Filters */}
        {activities.length>0 && (
          <div style={{marginBottom:14, display:"flex", gap:7, flexWrap:"wrap", alignItems:"center", animation:"fadeUp .3s ease"}}>
            <span style={{fontSize:10, fontWeight:800, color:"#9CA3AF", textTransform:"uppercase", letterSpacing:.8}}>City</span>
            {CITIES.map(c=>(
              <button key={c} onClick={()=>setCityFilter(c)} style={{padding:"4px 12px", borderRadius:20, border:"1.5px solid", borderColor:cityFilter===c?"#3B5BDB":"#D1D5DB", background:cityFilter===c?"#3B5BDB":"white", color:cityFilter===c?"white":"#374151", fontSize:12, fontWeight:700, cursor:"pointer"}}>
                {c}
              </button>
            ))}
            <span style={{fontSize:10, fontWeight:800, color:"#9CA3AF", textTransform:"uppercase", letterSpacing:.8, marginLeft:4}}>Type</span>
            {categories.map(cat=>(
              <button key={cat} onClick={()=>setFilter(cat)} style={{padding:"4px 12px", borderRadius:20, border:"1.5px solid", borderColor:filter===cat?"#3B5BDB":"#D1D5DB", background:filter===cat?"#3B5BDB":"white", color:filter===cat?"white":"#374151", fontSize:12, fontWeight:700, cursor:"pointer"}}>
                {(CATEGORY_META[cat]?.icon||"⭐")+" "+cat}
              </button>
            ))}
            <span style={{fontSize:12, color:"#9CA3AF", marginLeft:"auto"}}>
              {filtered.length} {loading?"(loading more…)":"activities"}
            </span>
          </div>
        )}

        {/* Activity grid */}
        {filtered.length>0 && (
          <div style={{display:"grid", gridTemplateColumns:"repeat(auto-fill,minmax(290px,1fr))", gap:14}}>
            {filtered.map((a,i)=><ActivityCard key={`${a.title}-${i}`} activity={a} index={i}/>)}
          </div>
        )}

        {/* Empty after search */}
        {!loading && searched && activities.length===0 && !error && (
          <div style={{textAlign:"center", padding:"60px 20px", color:"#9CA3AF"}}>
            <div style={{fontSize:48, marginBottom:12}}>🔍</div>
            <p style={{fontSize:16}}>No activities found. Try searching again!</p>
          </div>
        )}

        {/* Welcome */}
        {!searched && (
          <div style={{textAlign:"center", padding:"48px 20px", animation:"fadeUp .4s ease"}}>
            <div style={{fontSize:64, marginBottom:16}}>🎠</div>
            <h2 style={{color:"#111827", fontWeight:900, margin:"0 0 10px", fontSize:22}}>Ready to explore?</h2>
            <p style={{fontSize:14, color:"#6B7280", maxWidth:440, margin:"0 auto 8px", lineHeight:1.65}}>
              Click <strong>Find Activities</strong> to search for current kid-friendly events and classes in Palo Alto and Mountain View.
              Each card has a direct <strong>Add to Google Calendar</strong> link — one click and you're done.
            </p>
            <p style={{fontSize:13, color:"#9CA3AF"}}>
              The auto-schedule above also runs every <strong>Monday</strong> &amp; <strong>Friday</strong> at 8:00 AM.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
