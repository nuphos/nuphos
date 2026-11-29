// The sample post the visualization E2E renders (scripts/visualize-ui.mjs):
// what an agent following the nuphos-visualize skill writes.

const chart = `<div>
  <div class="nx-muted" style="font-size:12px;text-align:right" id="total"></div>
  <svg id="bars" viewBox="0 0 420 160" width="100%" role="img" aria-label="Signups by day"></svg>
  <div class="nx-muted" id="hint" style="font-size:12px">Hover or click a bar.</div>
</div>
<script>
var data=[["Mon",42],["Tue",58],["Wed",51],["Thu",73],["Fri",66],["Sat",29],["Sun",35]];
var svg=document.getElementById('bars'),max=80,w=420/data.length;
document.getElementById('total').textContent=data.reduce(function(s,d){return s+d[1]},0)+' total';
data.forEach(function(d,i){
  var h=d[1]/max*120,x=i*w+10,y=130-h;
  svg.insertAdjacentHTML('beforeend','<rect x="'+x+'" y="'+y+'" width="'+(w-20)+'" height="'+h+'" rx="4" fill="var(--nuphos-series-1)"><title>'+d[0]+': '+d[1]+'</title></rect>'+
    '<text x="'+(x+(w-20)/2)+'" y="148" text-anchor="middle" font-size="11" fill="var(--nuphos-text-secondary)">'+d[0]+'</text>');
});
svg.addEventListener('click',function(e){
  var r=e.target.closest('rect');if(r)document.getElementById('hint').textContent=r.textContent;
});
</script>`

const buttons = `<div style="display:flex;flex-direction:column;gap:8px">
  <div style="display:flex;gap:8px;flex-wrap:wrap">
    <button class="nx-btn primary" data-nuphos-send="Compare the Pro and Team plans in a table.">Send: compare plans</button>
    <button class="nx-btn" data-nuphos-insert="Draft an email to the team about ">Insert: draft an email</button>
    <button class="nx-btn" id="custom">Send with JS</button>
  </div>
  <span class="nx-muted" style="font-size:12px">Send asks you to confirm first; Insert only fills the composer.</span>
</div>
<script>
document.getElementById('custom').addEventListener('click',function(){
  window.nuphos.sendPrompt('Summarize this week: '+new Date().toDateString());
});
</script>`

const theme = `<div>
  <div class="nx-muted" style="font-size:12px;margin-bottom:6px" id="mode"></div>
  <div style="display:grid;grid-template-columns:repeat(6,1fr);gap:6px" id="swatches"></div>
  <p class="nx-muted" style="font-size:12px;margin:10px 0 0">Switch the app between light and dark: these colors follow without a reload.</p>
</div>
<script>
var box=document.getElementById('swatches');
for(var i=1;i<=6;i++)box.insertAdjacentHTML('beforeend','<div style="height:28px;border-radius:6px;background:var(--nuphos-series-'+i+')"></div>');
function show(t){document.getElementById('mode').textContent=t+' mode'}
show(window.nuphos.theme);window.nuphos.onThemeChange(show);
</script>`

const fence = (title: string, html: string) =>
  `\`\`\`nuphos-visualize title="${title}"\n${html}\n\`\`\``

export const VISUALIZE_DEMO_MARKDOWN = [
  'Signups peaked on Thursday:',
  fence('Weekly signups', chart),
  'Which plan should we look at next?',
  fence('Plan picker', buttons),
  'The colors follow light and dark:',
  fence('Theme swatches', theme),
  'A follow-up chip also works: :codex-followup[Explain this chart]{prompt="Explain the weekly signups chart in two sentences."}',
].join('\n\n')
