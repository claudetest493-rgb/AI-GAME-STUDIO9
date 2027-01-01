const $ = s => document.querySelector(s);
const feed = $('#feed'), picker = $('#images'), previews = $('#previews');
let selectedFiles = [];

function addMessage(name, text, kind='') {
  const card = document.createElement('article');
  card.className = `msg ${kind}`;
  const head = document.createElement('div'); head.className = 'msghead';
  const label = document.createElement('span'); label.textContent = name;
  const time = document.createElement('small'); time.textContent = new Date().toLocaleTimeString('ar-EG',{hour:'2-digit',minute:'2-digit'});
  head.append(label,time); card.append(head);
  if (text) { const body=document.createElement('div'); body.textContent=text; card.append(body); }
  feed.append(card); feed.scrollTop=feed.scrollHeight; return card;
}
function renderPreviews() {
  previews.replaceChildren();
  selectedFiles.forEach(file => { const img=document.createElement('img'); img.src=URL.createObjectURL(file); img.alt=file.name; previews.append(img); });
}
picker.addEventListener('change', () => {
  selectedFiles = [...picker.files].slice(0,4);
  renderPreviews();
});
async function checkHealth() {
  try {
    const r=await fetch('/api/health'); const d=await r.json();
    const ready=Object.values(d.configured).filter(Boolean).length;
    $('#status').textContent=`${ready}/3 نماذج متصلة`;
    $('#status').style.color=ready?'#8ce2bd':'#f5c66b';
  } catch { $('#status').textContent='الخادم غير متصل'; }
}
$('#composer').addEventListener('submit', async e => {
  e.preventDefault();
  const message=$('#message').value.trim();
  if (!message && !selectedFiles.length) return;
  const chosen=[...document.querySelectorAll('.agent input:checked')].map(x=>x.value);
  if (!chosen.length) { alert('اختر عضوًا واحدًا على الأقل.'); return; }
  const userCard=addMessage('أنت',message,'user');
  selectedFiles.forEach(file=>{const img=document.createElement('img');img.src=URL.createObjectURL(file);img.alt=file.name;userCard.append(img);});
  const form=new FormData(); form.append('message',message); form.append('room','solaria-main'); form.append('agents',chosen.join(','));
  selectedFiles.forEach(f=>form.append('images',f));
  $('#message').value=''; selectedFiles=[]; picker.value=''; renderPreviews();
  const button=$('#send');button.disabled=true;button.textContent='جاري الإرسال…';
  const waiting=addMessage('الفريق','جاري انتظار ردود النماذج…');
  try {
    const response=await fetch('/api/chat',{method:'POST',body:form});
    const data=await response.json(); waiting.remove();
    if (!response.ok) throw new Error(data.error||'تعذر إرسال الرسالة');
    const names={chatgpt:'ChatGPT',gemini:'Gemini',deepseek:'DeepSeek'};
    data.results.forEach(r=>addMessage(names[r.agent],r.ok?r.text:r.error,r.ok?'':'error'));
  } catch(err) { waiting.remove(); addMessage('النظام',err.message,'error'); }
  finally {button.disabled=false;button.textContent='إرسال للفريق ↑';}
}); 
checkHealth();