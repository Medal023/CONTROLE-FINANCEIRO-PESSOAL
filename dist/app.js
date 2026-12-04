import {months,readWorkbook} from './import.js';
import {allocateInstallments, allocateRecurringPayments, maxInstallments} from './installments.js';
import {createClient} from '@supabase/supabase-js';
import {SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY} from './supabase-config.js';

const el=id=>document.getElementById(id);
const legacyStorage='controle-financeiro-pessoal-v1';
let storage='';
const fallback={version:1,records:{},agenda:'',debts:[]};
let data={...fallback,records:{},debts:[]};
let activeUser=null, syncRevision=0, syncTimer=null, pendingLocalData=null, authMode='signin', loadingUserId=null;
let syncPending=false, syncInProgress=null, syncConflict=false, syncAccountVersion=0;
const supabase=createClient(SUPABASE_URL,SUPABASE_PUBLISHABLE_KEY,{auth:{autoRefreshToken:true,persistSession:true,detectSessionInUrl:true}});
let view='month', settingsTab='import', year='2026', month='0', editing=null, filter='', importMode='spreadsheet';
const selectedDebtIds=new Set();
let debtTargetYear=year,debtTargetMonth=month,debtTargetTouched=false;
const themeStorage='controle-financeiro-tema-v1';
let theme='light';
try{theme=localStorage.getItem(themeStorage)==='dark'?'dark':'light'}catch{}
function applyTheme(){document.documentElement.dataset.theme=theme}
applyTheme();
let deferredInstallPrompt=null;
function updateOfflineNotice(){
  const offline=!navigator.onLine;
  const notice=el('offlineNotice');
  const status=el('syncStatus');
  if(notice)notice.hidden=!offline;
  if(offline&&activeUser&&status)status.textContent='Offline · dados neste aparelho';
}
const currency=new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'});
const fmt=amount=>currency.format(amount);
const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const periodKey=()=>year+'-'+month;
const empty=()=>({items:[],income:null,ticket:null,note:''});
const get=(key=periodKey())=>data.records[key]||empty();
const put=()=>data.records[periodKey()]??=empty();
const round=value=>Math.round(value*100)/100;
const stats=p=>{
  const countedItems=p.items.filter(item=>!excludedFromMonthlyTotal.has(statusKey(item.status)));
  const total=countedItems.reduce((sum,item)=>sum+Math.round((item.amount??0)*100),0)/100;
  return {total,income:p.income??0,balance:round((p.income??0)-total),ticket:p.ticket};
};
function save(){
  try{if(storage)localStorage.setItem(storage,JSON.stringify(data))}
  catch{el('message').textContent='O navegador não conseguiu gravar os dados. Exporte um backup antes de sair.'}
  scheduleCloudSync();
}
const defaultStatuses=['Pago','Falta pagar','Próximo mês','Pago no crédito','Pago por Amanda','Acordo','Valor mínimo','Custo zero','Cancelado'];
const statusKey=value=>String(value??'').normalize('NFD').replace(/[\u0300-\u036f.]/g,'').trim().toLowerCase();
const excludedFromMonthlyTotal=new Set(['proximo mes','pago no credito','pago por amanda']);
const statuses=extra=>[...new Map([...defaultStatuses,...extra].map(s=>[statusKey(s),s])).values()];
const options=(values,active)=>values.map(s=>'<option'+(statusKey(s)===statusKey(active)?' selected':'')+'>'+esc(s)+'</option>').join('');
const color=s=>statusKey(s).startsWith('pago')?'paid':statusKey(s)==='proximo mes'?'next':statusKey(s)==='falta pagar'?'pending':'other';
const monthLabel=key=>months[Number(String(key).split('-')[0])]+(String(key).includes('-')?' · bloco histórico '+String(key).split('-')[1]:'');
const currentItems=()=>get().items;
const form=el('editor').querySelector('form');
const control=name=>form.elements.namedItem(name);

function setAuthMessage(message,error=false){
  el('authMessage').textContent=message;
  el('authMessage').classList.toggle('error',error);
}

function showAuth(){
  el('appShell').hidden=true;
  el('accountBar').hidden=true;
  el('authScreen').hidden=false;
}

function showApp(){
  el('authScreen').hidden=true;
  el('appShell').hidden=false;
  el('accountBar').hidden=false;
  el('userEmail').textContent=activeUser.email||'';
  render();
  updateOfflineNotice();
}

function setAuthMode(mode){
  authMode=mode;
  const recovery=mode==='setPassword';
  const requestReset=mode==='resetRequest';
  const signUp=mode==='signup';
  el('authForm').hidden=recovery;
  el('passwordForm').hidden=!recovery;
  el('passwordField').hidden=requestReset;
  el('authForm').querySelector('[name="password"]').required=!requestReset;
  el('authTitle').textContent=recovery?'Defina uma nova senha':signUp?'Crie sua conta':'Entre na sua conta';
  el('authSubtitle').textContent=recovery?'Escolha uma nova senha para acessar sua conta.':'Acesse seus lançamentos salvos com segurança em qualquer dispositivo.';
  el('authSubmit').textContent=requestReset?'Enviar link de recuperação':signUp?'Criar conta':'Entrar';
  el('authModeToggle').hidden=requestReset||recovery;
  el('forgotPassword').hidden=signUp||requestReset||recovery;
  el('backToSignIn').hidden=signUp===false&&!requestReset&&!recovery;
  if(signUp||requestReset)el('backToSignIn').hidden=false;
  if(recovery)el('backToSignIn').hidden=true;
  setAuthMessage('');
}

function hasRecords(value){
  return Boolean(value&&((Object.keys(value.records||{}).length>0)||value.agenda||value.items?.length||value.debts?.length));
}

function localDataFor(key){
  try{
    const saved=localStorage.getItem(key);
    return saved?validateBackup(JSON.parse(saved)):null;
  }catch{return null}
}

function hasPendingCloudSync(){
  try{return syncPending||Boolean(storage&&localStorage.getItem(storage+':pending')==='1')}catch{return syncPending}
}

function saveLocalAndMarkPending(){
  try{localStorage.setItem(storage,JSON.stringify(data))}catch{}
  markPendingCloudSync(true);
}

function markPendingCloudSync(pending){
  syncPending=pending;
  try{if(storage){if(pending)localStorage.setItem(storage+':pending','1');else localStorage.removeItem(storage+':pending')}}catch{}
}

function scheduleCloudSync(){
  if(!activeUser)return;
  markPendingCloudSync(true);
  if(syncConflict){showSyncConflict();return}
  if(!navigator.onLine){el('syncStatus').textContent='Offline · dados salvos neste aparelho';return}
  clearTimeout(syncTimer);
  el('syncStatus').textContent='Salvando na sua conta…';
  syncTimer=setTimeout(()=>{writeCloudState()},600);
}

function showSyncConflict(){
  syncConflict=true;
  el('syncStatus').textContent='Sincronização pausada: as versões deste aparelho e da conta são diferentes. Exporte um backup em Configurações.';
  el('syncStatus').classList.add('sync-error');
}

async function writeCloudState(){
  clearTimeout(syncTimer);
  if(!activeUser||!syncPending||syncConflict)return;
  if(!navigator.onLine){el('syncStatus').textContent='Offline · dados salvos neste aparelho';return}
  if(syncInProgress)return syncInProgress;

  const accountVersion=syncAccountVersion;
  const owner=activeUser.id;
  const baseRevision=syncRevision;
  const nextRevision=baseRevision+1;
  const snapshot=JSON.stringify(data);
  const payload={revision:nextRevision,state:JSON.parse(snapshot),updated_at:new Date().toISOString()};
  const ledger=supabase.from('controle_financeiro_ledgers');
  const request=baseRevision===0
    ? ledger.insert({owner,...payload}).select('revision').maybeSingle()
    : ledger.update(payload).eq('owner',owner).eq('revision',baseRevision).select('revision').maybeSingle();

  const saving=(async()=>{
    const result=await request;
    if(accountVersion!==syncAccountVersion)return false;
    if(['23505','CF001'].includes(result.error?.code)||(!result.error&&!result.data)){
      showSyncConflict();
      return false;
    }
    if(result.error){
      el('syncStatus').textContent='Não foi possível sincronizar. Os dados continuam neste dispositivo.';
      el('syncStatus').classList.add('sync-error');
      return false;
    }
    syncRevision=nextRevision;
    try{localStorage.setItem(storage+':revision',String(syncRevision))}catch{}
    if(snapshot===JSON.stringify(data)){
      markPendingCloudSync(false);
      el('syncStatus').textContent='Sincronizado';
      el('syncStatus').classList.remove('sync-error');
    }
    return true;
  })();
  syncInProgress=saving;
  let saved;
  try{saved=await saving}
  finally{if(syncInProgress===saving)syncInProgress=null}
  if(accountVersion!==syncAccountVersion)return;
  if(saved&&syncPending)await writeCloudState();
}

async function flushCloudState(){
  await writeCloudState();
  if(syncInProgress)await writeCloudState();
}

async function loadAccount(session){
  const user=session.user;
  const owner=user.id;
  const accountVersion=++syncAccountVersion;
  syncPending=false;
  syncConflict=false;
  syncInProgress=null;
  syncRevision=0;
  el('syncStatus').classList.remove('sync-error');
  showAuth();
  setAuthMessage('Carregando os dados da sua conta…');
  activeUser=user;
  storage=legacyStorage+':'+owner;
  data={...fallback,records:{},debts:[]};
  el('syncStatus').textContent='Carregando seus dados…';
  const {data:row,error}=await supabase.from('controle_financeiro_ledgers').select('state,revision').eq('owner',owner).maybeSingle();
  if(accountVersion!==syncAccountVersion)return;
  if(error){
    const accountCache=localDataFor(storage);
    if(accountCache){
      data=accountCache;
      syncPending=hasPendingCloudSync();
      try{syncRevision=Number(localStorage.getItem(storage+':revision'))||0}catch{syncRevision=0}
      pendingLocalData=null;
      el('localImportPrompt').hidden=true;
      showApp();
      el('syncStatus').textContent=navigator.onLine?'Cópia local carregada · aguardando sincronização':'Offline · dados neste aparelho';
      return;
    }
    activeUser=null;
    setAuthMessage(navigator.onLine?'Não consegui carregar os dados da conta. Verifique a conexão e tente entrar novamente.':'Este aparelho ainda não tem uma cópia dos dados. Conecte-se à internet e entre novamente.',true);
    showAuth();
    return;
  }
  if(row){
    const accountCache=localDataFor(storage);
    let cachedRevision=0;
    try{cachedRevision=Number(localStorage.getItem(storage+':revision'))||0}catch{}
    if(accountCache&&(hasPendingCloudSync()||cachedRevision>Number(row.revision))){
      data=accountCache;
      syncRevision=cachedRevision;
      markPendingCloudSync(true);
      pendingLocalData=null;
      el('localImportPrompt').hidden=true;
      showApp();
      if(syncRevision!==Number(row.revision))showSyncConflict();
      else await writeCloudState();
      return;
    }
    try{data=validateBackup(row.state)}
    catch{
      activeUser=null;
      setAuthMessage('Os dados salvos desta conta não puderam ser lidos. Eles foram preservados na nuvem.',true);
      showAuth();
      return;
    }
    syncRevision=Number(row.revision)||1;
    localStorage.setItem(storage,JSON.stringify(data));
    try{localStorage.setItem(storage+':revision',String(syncRevision))}catch{}
    markPendingCloudSync(false);
    pendingLocalData=null;
    el('localImportPrompt').hidden=true;
    showApp();
    el('syncStatus').textContent='Sincronizado';
    return;
  }
  try{syncRevision=Number(localStorage.getItem(storage+':revision'))||0}catch{syncRevision=0}
  const accountCache=localDataFor(storage);
  if(accountCache&&(hasPendingCloudSync()||hasRecords(accountCache))){
    data=accountCache;
    showApp();
    markPendingCloudSync(true);
    if(syncRevision>0)showSyncConflict();
    else await writeCloudState();
    return;
  }
  const legacy=localDataFor(legacyStorage);
  if(legacy&&hasRecords(legacy)){
    pendingLocalData=legacy;
    el('authForm').hidden=true;
    el('authModeToggle').hidden=true;
    el('forgotPassword').hidden=true;
    el('backToSignIn').hidden=true;
    el('authTitle').textContent='Usar dados deste navegador?';
    el('authSubtitle').textContent='Os registros deste navegador ainda não estão vinculados a uma conta.';
    el('localImportTitle').textContent='Dados salvos neste navegador para '+(user.email||'esta conta');
    el('localImportPrompt').hidden=false;
    showAuth();
    setAuthMessage('Escolha se deseja copiar esses dados para esta conta.');
    return;
  }
  pendingLocalData=null;
  data={...fallback,records:{}};
  showApp();
  if(syncRevision>0){showSyncConflict();return}
  saveLocalAndMarkPending();
  await writeCloudState();
}

async function handleAuthState(session){
  if(!session){
    ++syncAccountVersion;
    clearTimeout(syncTimer);
    syncInProgress=null;
    syncPending=false;
    syncConflict=false;
    activeUser=null;
    storage='';
    data={...fallback,records:{}};
    syncRevision=0;
    pendingLocalData=null;
    el('localImportPrompt').hidden=true;
    setAuthMode('signin');
    showAuth();
    return;
  }
  if(authMode==='setPassword')return;
  if(activeUser?.id===session.user.id&& !el('authScreen').hidden)return;
  if(activeUser?.id===session.user.id&&!el('appShell').hidden)return;
  if(loadingUserId===session.user.id)return;
  loadingUserId=session.user.id;
  try{await loadAccount(session)}
  finally{loadingUserId=null}
}

function render(){
  const allYears=[...new Set(['2023','2024','2025','2026','2027',year,...Object.keys(data.records).map(k=>k.split('-')[0])])].sort();
  el('year').innerHTML=options(allYears,year);
  const availableMonths=[...months.map((_,i)=>String(i)),...Object.keys(data.records).filter(k=>k.startsWith(year+'-')&&k.split('-').length>2).map(k=>k.slice(5))];
  if(!availableMonths.includes(month)) month='0';
  el('month').innerHTML=availableMonths.map(key=>'<option value="'+key+'" '+(key===month?'selected':'')+'>'+monthLabel(key)+'</option>').join('');
  el('periodControls').hidden=view==='settings'||view==='notes'||view==='debts';
  document.querySelectorAll('nav button').forEach(b=>b.setAttribute('aria-current',String(b.dataset.view===view)));
  const p=get(), s=stats(p);
  el('title').textContent=view==='dash'?'Dashboard financeiro':view==='debts'?'Dívidas':view==='notes'?'Bloco de anotações':view==='settings'?'Configurações':monthLabel(month)+' de '+year;
  el('subtitle').textContent=view==='dash'?'Comparativo anual e detalhamento do mês selecionado.':view==='debts'?'Dívidas movidas do controle mensal, com opção de retorno ao mês de origem.':view==='notes'?'Anotações gerais do controle financeiro.':view==='settings'?'Gerencie importações, backups e a aparência do painel.':'Contas, valores e situação de pagamento do mês.';
  el('cards').hidden=view==='notes'||view==='settings'||view==='debts';
  el('cards').innerHTML=view==='notes'||view==='settings'||view==='debts'?'':[['Total de débitos',fmt(s.total)],['Salário / receita',p.income===null?'—':fmt(s.income)],['Saldo líquido',fmt(s.balance)],['Ticket / benefício',p.ticket===null?(p.ticketText||'—'):fmt(p.ticket)]].map(([label,value],i)=>'<div class="metric"><span>'+label+'</span><strong class="'+(i===2&&s.balance<0?'negative':'')+'">'+esc(value)+'</strong></div>').join('');
  el('content').innerHTML=view==='month'?renderMonth(p,s):view==='dash'?renderDashboard(p):view==='debts'?renderDebts():view==='notes'?renderNotes():renderSettings();
  if(view==='debts'){
    const selectAll=el('content').querySelector('[data-select-all-debts]');
    const debtCount=(data.debts||[]).length;
    if(selectAll){const selectedCount=(data.debts||[]).filter(item=>selectedDebtIds.has(item.id)).length;selectAll.checked=debtCount>0&&selectedCount===debtCount;selectAll.indeterminate=selectedCount>0&&selectedCount<debtCount}
  }
}
const installmentLabel=item=>item?.installment?(item.installment.type==='recurrence'?'Pagamento recorrente ':'Parcela ')+item.installment.number+'/'+item.installment.count:'';

function table(p,s,editable){
  const rows=p.items.filter(item=>!editable||!filter||statusKey(item.status)===statusKey(filter));
  const list=rows.map(item=>'<tr><td><button class="entry" data-edit="'+esc(item.id)+'">'+esc(item.name)+'</button>'+(item.installment?'<span class="installment">'+installmentLabel(item)+'</span>':'')+(item.description?'<span class="hint">'+esc(item.description)+'</span>':'')+(item.note?'<span class="hint">Com anotação</span>':'')+(editable?'<button type="button" class="move-debt" data-move-debt="'+esc(item.id)+'">Mover para Dívidas</button>':'')+'</td><td class="amount">'+esc(item.amount===null?(item.valueLabel||'—'):fmt(item.amount))+'</td><td>'+(editable?'<select aria-label="Controle de '+esc(item.name)+'" data-status="'+esc(item.id)+'" class="status '+color(item.status)+'">'+options(statuses([item.status]),item.status)+'</select>':'<span class="status '+color(item.status)+'">'+esc(item.status)+'</span>')+'</td></tr>').join('');
  return '<div class="table-wrap"><table><thead><tr><th scope="col">'+esc(monthLabel(month).toUpperCase())+'</th><th scope="col" class="amount">VALORES</th><th scope="col">CONTROLE</th></tr></thead><tbody>'+ (list||'<tr><td colspan="3" class="empty">'+(filter&&editable?'Nenhuma dívida com esse status.':'Nenhuma dívida neste mês.')+'</td></tr>')+'</tbody>'+(editable?'<tfoot><tr class="total"><td>Total</td><td class="amount">'+fmt(s.total)+'</td><td>Débitos</td></tr><tr class="income"><td>Salário</td><td class="amount">'+(p.income===null?'—':fmt(s.income))+'</td><td>Receita</td></tr><tr class="balance"><td>Líquido</td><td class="amount '+(s.balance<0?'negative':'')+'">'+fmt(s.balance)+'</td><td>Sobra</td></tr><tr class="ticket"><td>Ticket</td><td class="amount">'+esc(p.ticket===null?(p.ticketText||'—'):fmt(p.ticket))+'</td><td>Benefício</td></tr></tfoot>':'')+'</table></div>';
}
function renderMonth(p,s){
  const different=p.original&&(p.original.total!==null&&p.original.total!==s.total||p.original.balance!==null&&p.original.balance!==s.balance);
  return '<div class="layout"><section class="panel"><div class="panel-head"><h2>Dívidas do mês</h2><div class="tools"><select class="filter" id="filter" aria-label="Filtrar por status"><option value="">Todos os status</option>'+options(statuses([...new Set(p.items.map(i=>i.status))]),filter)+'</select><button class="primary" id="add">+ Nova dívida</button></div></div>'+table(p,s,true)+(different?'<p class="pad">Valores na planilha de origem · Débitos '+(p.original.total===null?'—':fmt(p.original.total))+' · Líquido '+(p.original.balance===null?'—':fmt(p.original.balance))+'</p>':'')+'</section><aside class="panel pad"><h3>Receita e benefício</h3><label>Salário / receita (R$)<input data-field="income" type="number" step=".01" value="'+esc(p.income)+'"></label><label>Ticket / benefício (R$)<input data-field="ticket" type="number" step=".01" value="'+esc(p.ticket)+'"></label><h3>Anotações do mês</h3><label><textarea aria-label="Anotações do mês" data-field="note" rows="6" placeholder="Escreva lembretes e observações">'+esc(p.note)+'</textarea></label></aside></div>';
}
function renderDashboard(p){
  const values=months.map((_,i)=>stats(get(year+'-'+i)));
  const max=Math.max(1,...values.flatMap(v=>[v.total,v.income]));
  const bars=values.map((v,i)=>'<div class="barset" title="'+months[i]+' · gastos '+fmt(v.total)+' · receita '+fmt(v.income)+'"><div class="bar" style="height:'+Math.max(0,v.total/max*100)+'%"></div><div class="bar salary" style="height:'+Math.max(0,v.income/max*100)+'%"></div><small>'+months[i].slice(0,3)+'</small></div>').join('');
  const rows=values.map((v,i)=>'<tr><td><button class="entry" data-month="'+i+'">'+months[i]+'</button></td><td class="amount">'+fmt(v.total)+'</td><td class="amount">'+fmt(v.income)+'</td><td class="amount '+(v.balance<0?'negative':'')+'">'+fmt(v.balance)+'</td></tr>').join('');
  const totals=values.reduce((sum,v)=>({total:sum.total+v.total,income:sum.income+v.income,balance:sum.balance+v.balance}),{total:0,income:0,balance:0});
  return '<div class="layout"><section class="panel"><div class="pad"><h2>Comparativo de '+year+'</h2><div class="chart" aria-hidden="true">'+bars+'</div><div class="legend">🔵 Gastos &nbsp; 🟠 Salário / receita</div></div><div class="table-wrap"><table><thead><tr><th>Mês</th><th class="amount">Gastos</th><th class="amount">Receita</th><th class="amount">Líquido</th></tr></thead><tbody>'+rows+'</tbody><tfoot><tr class="total"><td>Ano</td><td class="amount">'+fmt(totals.total)+'</td><td class="amount">'+fmt(totals.income)+'</td><td class="amount">'+fmt(totals.balance)+'</td></tr></tfoot></table></div></section><section class="panel"><div class="panel-head"><h3>Detalhamento do mês</h3></div>'+table(p,stats(p),false)+'</section></div>';
}
function renderNotes(){
  return '<section class="panel pad general-notes"><label>Anotações<textarea aria-label="Anotações gerais" data-field="agenda" rows="16" placeholder="Escreva suas anotações gerais aqui">'+esc(data.agenda)+'</textarea></label></section>';
}
function renderDebts(){
  const debts=data.debts||[];
  if(!debtTargetTouched){debtTargetYear=year;debtTargetMonth=month}
  for(const id of [...selectedDebtIds])if(!debts.some(item=>item.id===id))selectedDebtIds.delete(id);
  const selectedCount=debts.filter(item=>selectedDebtIds.has(item.id)).length;
  const total=debts.reduce((sum,item)=>sum+(Number.isFinite(item.amount)?item.amount:0),0);
  const rows=debts.map(item=>'<tr><td class="debt-select-cell"><input type="checkbox" data-debt-select="'+esc(item.id)+'" aria-label="Selecionar '+esc(item.name)+'" '+(selectedDebtIds.has(item.id)?'checked':'')+'></td><td><strong>'+esc(item.name)+'</strong>'+(item.installment?'<span class="installment">'+installmentLabel(item)+'</span>':'')+(item.description?'<span class="hint">'+esc(item.description)+'</span>':'')+(item.note?'<span class="hint">Com anotação</span>':'')+'<span class="hint">Origem: '+esc(periodName(item.originPeriod))+'</span></td><td class="amount">'+esc(item.amount===null?(item.valueLabel||'—'):fmt(item.amount))+'</td><td><button type="button" data-edit-debt="'+esc(item.id)+'">Editar valor</button> <button type="button" data-return-debt="'+esc(item.id)+'">Voltar à origem</button></td></tr>').join('');
  const monthsSelect='<select id="debtTargetMonth" aria-label="Mês de destino">'+months.map((name,index)=>'<option value="'+index+'" '+(String(index)===String(debtTargetMonth)?'selected':'')+'>'+esc(name)+'</option>').join('')+'</select>';
  const bulk='<div class="debt-bulk pad"><div class="debt-bulk-grid"><label for="debtTargetMonth">Mês de destino'+monthsSelect+'</label><label for="debtTargetYear">Ano de destino<input id="debtTargetYear" type="number" min="1900" max="9999" step="1" value="'+esc(debtTargetYear)+'"></label></div><p>'+selectedCount+' lançamento(s) selecionado(s). Escolha o mês e o ano para devolver os itens.</p><div class="tools debt-bulk-actions"><button type="button" class="primary" data-bulk-debt-action="return" '+(selectedCount?'':'disabled')+'>Devolver selecionadas</button><button type="button" class="danger-button" data-bulk-debt-action="delete" '+(selectedCount?'':'disabled')+'>Excluir selecionadas</button></div></div>';
  return '<section class="panel"><div class="panel-head"><h2>Dívidas</h2><span>'+debts.length+' lançamento(s) · '+fmt(total)+'</span></div><p class="debt-description">Os lançamentos nesta aba ficam fora dos totais mensais. Selecione vários para devolver a um mês escolhido ou excluir.</p>'+bulk+'<div class="table-wrap"><table class="debt-table"><thead><tr><th class="debt-select-cell"><input type="checkbox" data-select-all-debts aria-label="Selecionar todas as dívidas"></th><th>DÍVIDA</th><th class="amount">VALOR</th><th>AÇÃO</th></tr></thead><tbody>'+(rows||'<tr><td colspan="4" class="empty">Nenhuma dívida movida para esta aba.</td></tr>')+'</tbody></table></div></section>';
}
const periodName=key=>{const [y]=String(key||'').split('-');return monthLabel(String(key).slice(5))+' de '+y};
function moveToDebts(id){
  const period=periodKey();
  const source=get(period);
  const index=source.items.findIndex(item=>item.id===id);
  if(index<0)return;
  const [item]=source.items.splice(index,1);
  data.debts??=[];
  data.debts.push({...item,originPeriod:period,movedAt:new Date().toISOString()});
  save();el('message').textContent='Débito movido para a aba Dívidas.';render();
}
function returnDebtToMonth(id){
  const index=(data.debts||[]).findIndex(item=>item.id===id);
  if(index<0)return;
  const [debt]=data.debts.splice(index,1);
  const period=debt.originPeriod||periodKey();
  data.records[period]??=empty();
  const {originPeriod,movedAt,...item}=debt;
  data.records[period].items.push(item);
  const targetYear=period.slice(0,4),targetMonth=period.slice(5);
  year=targetYear;month=targetMonth;view='month';filter='';
  save();el('message').textContent='Débito devolvido ao mês de origem.';render();
}
function returnSelectedDebtsToPeriod(){
  const ids=new Set(selectedDebtIds);
  if(!ids.size)return;
  const destinationYear=String(debtTargetYear);
  if(!/^\d{4}$/.test(destinationYear)||Number(destinationYear)<1900||Number(destinationYear)>9999){el('message').textContent='Informe um ano válido entre 1900 e 9999.';return}
  const destinationMonth=String(Number(debtTargetMonth));
  const period=destinationYear+'-'+destinationMonth;
  const returning=(data.debts||[]).filter(item=>ids.has(item.id));
  if(!returning.length)return;
  const target=data.records[period]??=empty();
  data.debts=data.debts.filter(item=>!ids.has(item.id));
  for(const debt of returning){const {originPeriod,movedAt,...item}=debt;target.items.push(item)}
  selectedDebtIds.clear();year=destinationYear;month=destinationMonth;view='month';filter='';
  save();el('message').textContent=returning.length+' lançamento(s) devolvido(s) para '+periodName(period)+'.';render();
}
function deleteSelectedDebts(){
  const ids=new Set(selectedDebtIds);
  if(!ids.size)return;
  const count=(data.debts||[]).filter(item=>ids.has(item.id)).length;
  if(!count||!confirm('Excluir permanentemente '+count+' lançamento(s) selecionado(s)?'))return;
  data.debts=data.debts.filter(item=>!ids.has(item.id));
  selectedDebtIds.clear();
  save();el('message').textContent=count+' lançamento(s) excluído(s).';render();
}
function renderSettings(){
  const info=data.importInfo;
  const imported=info?.fileName?'<div class="import-summary"><strong>Planilha importada</strong><span>'+esc(info.fileName)+'</span><span>'+Number(info.monthCount||0)+' meses · '+esc(info.importedAt||'')+'</span></div>':'<p class="hint">Nenhuma planilha foi importada nesta conta ainda.</p>';
  const importPanel='<section class="panel pad"><h2>Alimentar o painel pela planilha</h2><p>Importe sua planilha Excel para preencher os meses, os lançamentos e o dashboard. Os dados importados ficam sincronizados com sua conta.</p>'+imported+'<label class="settings-option"><input id="replaceExisting" type="checkbox" checked> Substituir os dados atuais pelos dados do arquivo importado</label><p class="hint">A importação atualiza o painel assim que termina. Exporte um backup antes de substituir dados que queira guardar.</p><button class="primary" id="import">Escolher planilha Excel</button></section>';
  const cloudHistory='<hr><h2>Histórico na nuvem</h2><p>Consulte e baixe as versões salvas na sua conta. Para usar uma versão baixada, escolha Restaurar backup acima.</p><button type="button" id="loadCloudBackups">Ver backups da conta</button><p id="cloudBackupStatus" role="status"></p><div id="cloudBackupList"></div>';
  const backupPanel='<section class="panel pad"><h2>Backup dos dados</h2><p>Exporte uma cópia dos lançamentos e das anotações para guardar ou transferir para outra conta.</p><div class="tools"><button id="backup" class="primary">Exportar backup</button><button id="restoreBackup">Restaurar backup</button></div><p class="hint">Restaurar backup substitui os dados desta conta.</p>'+cloudHistory+'<hr><h2>Planilha</h2><p>Baixe os lançamentos em CSV para abrir no Excel. Para restaurar todos os dados do painel, use o backup JSON acima.</p><div class="tools"><button id="downloadSheet">Baixar planilha no dispositivo</button><button id="shareSheet">Compartilhar planilha (Google Drive)</button><button id="import">Importar Excel do dispositivo</button><a href="https://drive.google.com/" target="_blank" rel="noopener noreferrer">Abrir Google Drive</a></div><label class="settings-option"><input id="replaceExisting" type="checkbox"> Substituir os dados mensais</label><p class="hint">Para importar do Drive, selecione-o no explorador de arquivos ou baixe o Excel no Drive primeiro. Para salvar, escolha Drive no menu de compartilhamento, se disponível, ou envie o CSV baixado pelo site do Drive.</p></section>';
  const appearancePanel='<section class="panel pad"><h2>Aparência</h2><p>Escolha o tema usado no painel financeiro. A alteração é aplicada imediatamente e fica salva neste navegador.</p><label for="themeChoice">Tema do painel<select id="themeChoice"><option value="light" '+(theme==='light'?'selected':'')+'>Dia — tema claro</option><option value="dark" '+(theme==='dark'?'selected':'')+'>Noite — tema escuro</option></select></label><p class="hint">Sua escolha pode ser diferente em cada dispositivo ou navegador.</p></section>';
  return '<section class="settings"><nav class="settings-tabs" aria-label="Abas de configurações"><button data-settings-tab="import" aria-current="'+(settingsTab==='import')+'">Importação de planilha</button><button data-settings-tab="backup" aria-current="'+(settingsTab==='backup')+'">Dados e backup</button><button data-settings-tab="appearance" aria-current="'+(settingsTab==='appearance')+'">Aparência</button></nav>'+(settingsTab==='import'?importPanel:settingsTab==='backup'?backupPanel:appearancePanel)+'</section>';
}
function installmentCount() {
  if(control('payment').value==='credit')return control('count').valueAsNumber;
  return control('recurrence').value==='monthly'?control('recurrenceCount').valueAsNumber:1;
}

function updatePayment() {
  const credit=control('payment').value==='credit';
  if(credit)control('recurrence').value='none';
  const recurring=!credit&&control('recurrence').value==='monthly';
  const count=installmentCount();
  const divided=credit&&count>1&&!editing;
  const repeat=recurring&&!editing;
  el('countField').hidden=!credit;
  control('count').disabled=!credit||Boolean(editing);
  control('count').required=credit&&!editing;
  control('count').max=maxInstallments;
  el('recurrenceCountField').hidden=!recurring;
  control('recurrence').disabled=credit||Boolean(editing);
  control('recurrenceCount').disabled=!recurring||Boolean(editing);
  control('recurrenceCount').required=repeat;
  control('recurrenceCount').max=maxInstallments;
  el('recurrenceHint').hidden=!credit;
  control('amount').required=divided||repeat;
  control('amount').min=divided||repeat?'0.01':'';
  control('amount').setCustomValidity('');
  el('amountLabel').textContent=editing&&el('installmentInfo').textContent?'Valor do pagamento (R$)':divided?'Valor total da compra (R$)':repeat?'Valor por pagamento (R$)':'Valor (R$)';
  const preview=el('installmentPreview');
  preview.textContent=credit&&!divided?'Em 1x, a dívida fica apenas no mês selecionado.':'';
  if(!divided&&!repeat)return;
  preview.textContent=repeat?'Os pagamentos começam em '+monthLabel(month)+' de '+year+'.':'As parcelas começam em '+monthLabel(month)+' de '+year+'.';
  const countControl=repeat?control('recurrenceCount'):control('count');
  if(!control('amount').value||!countControl.validity.valid||!control('amount').validity.valid)return;
  try {
    const schedule=repeat?allocateRecurringPayments(year,month,control('amount').valueAsNumber,count):allocateInstallments(year,month,control('amount').valueAsNumber,count);
    const first=schedule[0], last=schedule.at(-1);
    const values=first.amount===last.amount?fmt(first.amount):fmt(last.amount)+' a '+fmt(first.amount);
    preview.textContent=repeat?count+' pagamentos de '+values+' · '+monthLabel(month)+' de '+year+' até '+monthLabel(last.month)+' de '+last.year+'.':count+' parcelas de '+values+' · '+monthLabel(month)+' de '+year+' até '+monthLabel(last.month)+' de '+last.year+'.';
  } catch(error) {
    preview.textContent=error.message;
    control('amount').setCustomValidity(error.message);
  }
}
for(const field of ['payment','count','recurrence','recurrenceCount','amount']) control(field).addEventListener(['payment','recurrence'].includes(field)?'change':'input',updatePayment);

function edit(id){
  const item=currentItems().find(i=>i.id===id);
  editing=item?.id??null;
  el('dialogTitle').textContent=item?'Editar dívida':'Nova dívida';
  control('name').value=item?.name??'';
  control('amount').value=item?.amount??'';
  const status=item?.status??'Falta pagar';
  control('status').innerHTML=options(statuses([status]),status);
  control('description').value=item?.description??'';
  control('note').value=item?.note??'';
  el('remove').hidden=!item;
  el('paymentFields').hidden=Boolean(item);
  el('installmentInfo').hidden=!item?.installment;
  el('installmentInfo').textContent=item?.installment?installmentLabel(item)+' · alterações valem para este lançamento.':'';
  control('payment').value='single';
  control('count').value='1';
  control('recurrence').value='none';
  control('recurrenceCount').value='2';
  updatePayment();
  el('editor').showModal();
}
form.addEventListener('submit',event=>{
  event.preventDefault();
  const name=control('name').value.trim();
  if(!name){control('name').focus();return}
  const amount=control('amount').valueAsNumber;
  const fields={name,amount:Number.isFinite(amount)?amount:null,status:control('status').value,description:control('description').value,note:control('note').value};
  if(editing){
    const old=currentItems().find(i=>i.id===editing);
    if(!old)return;
    Object.assign(old,fields,{valueLabel:Number.isFinite(amount)?'':old.valueLabel||''});
  }else{
    let schedule;
    try {
      schedule=control('payment').value!=='credit'&&control('recurrence').value==='monthly'
        ?allocateRecurringPayments(year,month,fields.amount,installmentCount())
        :allocateInstallments(year,month,fields.amount,installmentCount());
    } catch(error) {
      control('amount').setCustomValidity(error.message);
      control('amount').reportValidity();
      return;
    }
    for(const [index,entry] of schedule.entries()){
      const destination=data.records[entry.year+'-'+entry.month]??=empty();
      destination.items.push({...fields,id:crypto.randomUUID(),valueLabel:'',amount:entry.amount,status:index===0?fields.status:'Falta pagar',...(entry.installment&&{installment:entry.installment})});
    }
    if(schedule.length>1)el('message').textContent=schedule[0].installment?.type==='recurrence'?schedule.length+' pagamentos recorrentes lançados nos meses correspondentes.':schedule.length+' parcelas lançadas nos meses correspondentes.';
  }
  save();
  el('editor').close();
  render();
});
el('remove').onclick=()=>{
  if(!editing||!confirm('Excluir este lançamento do mês?'))return;
  const p=put();
  p.items=p.items.filter(i=>i.id!==editing);
  save();
  el('editor').close();
  render();
};
el('cancel').onclick=()=>el('editor').close();
el('year').onchange=e=>{year=e.target.value;filter='';render()};
el('month').onchange=e=>{month=e.target.value;filter='';render()};
el('newyear').onclick=()=>{
  const value=prompt('Digite o ano que deseja abrir.',String(Number(year)+1));
  if(!value) return;
  if(!/^[1-9]\d{3}$/.test(value)){el('message').textContent='Informe um ano com quatro dígitos.';return}
  year=value;month='0';put();save();render();
};
document.querySelector('nav').onclick=e=>{
  if(e.target.dataset.view){view=e.target.dataset.view;render()}
};
el('content').addEventListener('click',e=>{
  const button=e.target.closest('button');
  if(!button)return;
  if(button.dataset.settingsTab){settingsTab=button.dataset.settingsTab;render()}
  if(button.id==='import'){importMode='spreadsheet';el('file').accept='.xlsx';el('file').click()}
  if(button.id==='restoreBackup'){importMode='backup';el('file').accept='.json';el('file').click()}
  if(button.id==='backup') exportBackup();
  if(button.id==='loadCloudBackups') loadCloudBackups(button);
  if(button.dataset.moreCloudBackups) loadCloudBackups(button,button.dataset.moreCloudBackups);
  if(button.dataset.cloudBackup) downloadCloudBackup(button);
  if(button.id==='downloadSheet'||button.id==='shareSheet') exportSheet(button.id==='shareSheet');
});
el('content').onclick=e=>{
  const button=e.target.closest('button');
  if(!button)return;
  if(button.dataset.bulkDebtAction==='return'){returnSelectedDebtsToPeriod();return}
  if(button.dataset.bulkDebtAction==='delete'){deleteSelectedDebts();return}
  if(button.id==='add') edit(null);
  if(button.dataset.edit) edit(button.dataset.edit);
  if(button.dataset.moveDebt) moveToDebts(button.dataset.moveDebt);
  if(button.dataset.editDebt){
    const item=data.debts.find(d=>d.id===button.dataset.editDebt);
    if(!item)return;
    const raw=prompt('Novo valor em reais para '+item.name, item.amount==null?'':item.amount.toFixed(2).replace('.',','));
    if(raw===null)return;
    const value=raw.trim();
    if(!/^-?\d{1,12}([.,]\d{1,2})?$/.test(value)){el('message').textContent='Informe um valor como 250,00.';return}
    item.amount=Number(value.replace(',','.'));item.valueLabel='';
    save();el('message').textContent='Valor da dívida atualizado.';render();
  }
  if(button.dataset.returnDebt) returnDebtToMonth(button.dataset.returnDebt);
  if(button.dataset.month!=null){month=button.dataset.month;filter='';render()}
};
el('content').oninput=e=>{
  const field=e.target.dataset.field;
  if(field==='agenda'){data.agenda=e.target.value;save()}
  if(field==='note'){put().note=e.target.value;save()}
  if(['income','ticket'].includes(field)&&e.target.validity.valid){
    put()[field]=Number.isFinite(e.target.valueAsNumber)?e.target.valueAsNumber:null;
    if(field==='ticket') put().ticketText='';
    save();
  }
};
el('content').onchange=e=>{
  const t=e.target;
  if(t.matches('[data-select-all-debts]')){
    if(t.checked)for(const item of data.debts||[])selectedDebtIds.add(item.id);
    else selectedDebtIds.clear();
    render();return;
  }
  if(t.matches('[data-debt-select]')){
    if(t.checked)selectedDebtIds.add(t.dataset.debtSelect);
    else selectedDebtIds.delete(t.dataset.debtSelect);
    render();return;
  }
  if(t.id==='debtTargetMonth'){debtTargetMonth=t.value;debtTargetTouched=true;return}
  if(t.id==='debtTargetYear'){
    if(!t.validity.valid||!/^\d{4}$/.test(t.value)){el('message').textContent='Informe um ano válido entre 1900 e 9999.';t.value=debtTargetYear;return}
    debtTargetYear=t.value;debtTargetTouched=true;return;
  }
  if(t.id==='themeChoice'){
    theme=t.value==='dark'?'dark':'light';
    try{localStorage.setItem(themeStorage,theme)}catch{}
    applyTheme();
  }
  if(t.id==='filter'){filter=t.value;render()}
  if(t.dataset.status){
    const item=currentItems().find(i=>i.id===t.dataset.status);
    if(item){item.status=t.value;save();render()}
  }
  if(['income','ticket'].includes(t.dataset.field)){
    if(!t.reportValidity())return;
    put()[t.dataset.field]=Number.isFinite(t.valueAsNumber)?t.valueAsNumber:null;
    if(t.dataset.field==='ticket') put().ticketText='';
    save();render();
  }
};

function validateBackup(backup){
  const numeric=n=>n===null||typeof n==='number'&&Number.isFinite(n);
  const optionalText=s=>s==null||typeof s==='string';
  if(backup?.version!==1||!backup.records||typeof backup.records!=='object'||Array.isArray(backup.records)||!optionalText(backup.agenda)) throw Error('Backup inválido.');
  backup.debts??=[];
  if(!Array.isArray(backup.debts))throw Error('O backup contém uma lista de dívidas inválida.');
  const debtIds=new Set();
  for(const debt of backup.debts){
    if(!debt||typeof debt.id!=='string'||!debt.id||debtIds.has(debt.id)||typeof debt.name!=='string'||!numeric(debt.amount)||typeof debt.status!=='string'||!/^\d{4}-(?:[0-9]|1[01])(?:-\d+)?$/.test(debt.originPeriod)||!optionalText(debt.note)||!optionalText(debt.description)||!optionalText(debt.valueLabel))throw Error('O backup contém uma dívida movida inválida.');
    const installment=debt.installment;
    if(installment!=null&&(!Number.isInteger(installment.number)||!Number.isInteger(installment.count)||installment.count<2||installment.count>maxInstallments||installment.number<1||installment.number>installment.count))throw Error('O backup contém uma parcela inválida.');
    debtIds.add(debt.id);
  }
  for(const [key,p] of Object.entries(backup.records)){
    if(!/^\d{4}-(?:[0-9]|1[01])(?:-\d+)?$/.test(key)||!p||!Array.isArray(p.items)||!numeric(p.income)||!numeric(p.ticket)||!optionalText(p.note)||!optionalText(p.ticketText))throw Error('O backup contém um mês inválido.');
    if(p.original&&(!numeric(p.original.total)||!numeric(p.original.balance)))throw Error('O backup contém totais inválidos.');
    const ids=new Set();
    for(const i of p.items){
      if(!i||typeof i.id!=='string'||!i.id||ids.has(i.id)||typeof i.name!=='string'||!numeric(i.amount)||typeof i.status!=='string'||!optionalText(i.note)||!optionalText(i.description)||!optionalText(i.valueLabel))throw Error('O backup contém uma dívida inválida.');
      const installment=i.installment;
      if(installment!=null&&(!Number.isInteger(installment.number)||!Number.isInteger(installment.count)||installment.count<2||installment.count>maxInstallments||installment.number<1||installment.number>installment.count))throw Error('O backup contém uma parcela inválida.');
      ids.add(i.id);
    }
  }
  return backup;
}
el('file').onchange=async e=>{
  const [file]=e.target.files;
  if(!file)return;
  const button=document.querySelector('#import, #restoreBackup');
  button.disabled=true;
  el('message').textContent=importMode==='spreadsheet'?'Importando planilha…':'Restaurando backup…';
  try{
    if(file.size>15_000_000)throw Error('Selecione um arquivo de até 15 MB.');
    const json=importMode==='backup';
    const next=validateBackup(json?JSON.parse(await file.text()):await readWorkbook(file));
    const replace=json||(el('replaceExisting')?.checked??true);
    if(replace&&(Object.keys(data.records).length||data.agenda||(data.debts||[]).length)&&!confirm('Substituir os dados desta conta pelo arquivo selecionado?')){el('message').textContent='Operação cancelada.';return}
    if(!replace&&!json){
      for(const [key,period] of Object.entries(next.records))data.records[key]=period;
      if(next.agenda)data.agenda=next.agenda;
      next.records=data.records;
      next.agenda=data.agenda;
    }
    if(!json)next.debts=data.debts||[];
    if(!json)next.importInfo={fileName:file.name,importedAt:new Date().toLocaleString('pt-BR'),monthCount:Object.keys(next.records).length};
    data=next;
    const keys=Object.keys(data.records).sort();
    if(keys.length){year=keys.at(-1).slice(0,4);month=Object.keys(data.records).find(k=>k.startsWith(year+'-')).slice(5)}
    filter='';view='month';
    el('message').textContent=(json?'Backup restaurado. ':'Planilha importada. ')+keys.length+' blocos mensais carregados no painel.';
    save();render();
  }catch(error){el('message').textContent='Falha na importação. '+error.message}
  finally{button.disabled=false;e.target.value=''}
};
async function exportSheet(share){
  const cell=value=>{
    let s=String(value??'');
    if(typeof value==='string'&&/^[\s\uFEFF]*[=+@-]|^[\t\r\n]/.test(s))s="'"+s;
    return '"'+s.replaceAll('"','""')+'"';
  };
  const rows=[['Área','Período','Dívida','Valor (R$)','Parcela','Status','Descrição','Anotações']];
  const add=(area,key,i)=>rows.push([area,periodName(key),i.name,i.amount==null?i.valueLabel:i.amount.toFixed(2).replace('.',','),installmentLabel(i),i.status,i.description,i.note]);
  for(const [key,p] of Object.entries(data.records).sort())for(const item of p.items)add('Mensal',key,item);
  for(const item of data.debts||[])add('Dívidas',item.originPeriod,item);
  const file=new File(['\uFEFF'+rows.map(row=>row.map(cell).join(';')).join('\r\n')],'controle-financeiro.csv',{type:'text/csv'});
  if(share&&navigator.canShare?.({files:[file]})){
    try{await navigator.share({files:[file]});return}catch(error){if(error.name==='AbortError')return}
  }
  if(share)el('message').textContent='Planilha baixada. Abra o Google Drive para enviar o arquivo.';
  const url=URL.createObjectURL(file);
  const link=document.createElement('a');link.href=url;link.download=file.name;link.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function downloadBackup(snapshot,filename){
  const url=URL.createObjectURL(new Blob([JSON.stringify(snapshot,null,2)],{type:'application/json'}));
  const link=document.createElement('a');
  link.href=url;
  link.download=filename;
  link.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}

function exportBackup(){
  downloadBackup(data,'controle-financeiro-backup.json');
}

async function loadCloudBackups(button,beforeId){
  const owner=activeUser?.id;
  const status=el('cloudBackupStatus');
  const list=el('cloudBackupList');
  if(!owner||!status||!list)return;
  if(!navigator.onLine){status.textContent='Conecte-se à internet para consultar os backups.';return}
  button.disabled=true;
  status.textContent='Carregando backups…';
  try{
    const pageSize=20;
    let query=supabase.from('controle_financeiro_backups').select('id,revision,saved_at')
      .eq('owner',owner).order('id',{ascending:false}).limit(pageSize+1);
    if(beforeId)query=query.lt('id',beforeId);
    const {data:backups,error}=await query;
    if(activeUser?.id!==owner||!list.isConnected)return;
    if(error)throw error;
    const dateFormat=new Intl.DateTimeFormat('pt-BR',{dateStyle:'short',timeStyle:'short'});
    const visible=backups.slice(0,pageSize);
    const rows=visible.map(backup=>{
      const date=dateFormat.format(new Date(backup.saved_at));
      return '<tr><td>'+esc(date)+'</td><td>'+esc(backup.revision)+'</td><td><button type="button" data-cloud-backup="'+esc(backup.id)+'" aria-label="Baixar backup de '+esc(date)+', revisão '+esc(backup.revision)+'">Baixar JSON</button></td></tr>';
    }).join('');
    if(!beforeId)list.innerHTML='<div class="table-wrap" '+(visible.length?'':'hidden')+'><table><thead><tr><th scope="col">Data e hora</th><th scope="col">Revisão</th><th scope="col">Backup</th></tr></thead><tbody></tbody></table></div>';
    list.querySelector('tbody').insertAdjacentHTML('beforeend',rows);
    if(beforeId)button.remove();
    if(backups.length>pageSize){
      list.insertAdjacentHTML('beforeend','<button type="button" data-more-cloud-backups="'+esc(visible.at(-1).id)+'">Ver backups mais antigos</button>');
    }
    status.textContent=list.querySelector('tbody').rows.length?'':'Ainda não há versões salvas para esta conta.';
    if(beforeId&&visible.length)list.querySelector('[data-cloud-backup="'+visible[0].id+'"]').focus();
  }catch{
    status.textContent='Não foi possível carregar o histórico. Tente novamente.';
  }finally{
    button.disabled=false;
  }
}

async function downloadCloudBackup(button){
  const owner=activeUser?.id;
  const status=el('cloudBackupStatus');
  if(!owner||!status)return;
  if(!navigator.onLine){status.textContent='Conecte-se à internet para baixar o backup.';return}
  button.disabled=true;
  status.textContent='Preparando o backup…';
  try{
    const {data:backup,error}=await supabase.from('controle_financeiro_backups').select('state')
      .eq('owner',owner).eq('id',button.dataset.cloudBackup).maybeSingle();
    if(activeUser?.id!==owner||!status.isConnected)return;
    if(error||!backup)throw error||Error('Backup indisponível');
    downloadBackup(validateBackup(backup.state),'controle-financeiro-backup-'+button.dataset.cloudBackup+'.json');
    status.textContent='Backup baixado.';
  }catch{
    status.textContent='Não foi possível baixar este backup. Tente novamente.';
  }finally{
    button.disabled=false;
  }
}

el('authModeToggle').onclick=()=>setAuthMode(authMode==='signup'?'signin':'signup');
el('forgotPassword').onclick=()=>setAuthMode('resetRequest');
el('backToSignIn').onclick=()=>setAuthMode('signin');

el('authForm').addEventListener('submit',async event=>{
  event.preventDefault();
  const authForm=event.currentTarget;
  const email=authForm.elements.email.value.trim();
  const password=authForm.elements.password.value;
  const submit=el('authSubmit');
  submit.disabled=true;
  setAuthMessage('');
  try{
    if(authMode==='signup'){
      const {data:result,error}=await supabase.auth.signUp({email,password,options:{emailRedirectTo:new URL('./',window.location.href).toString()}});
      if(error)throw error;
      if(result.session)await handleAuthState(result.session);
      else setAuthMessage('Conta criada. Confira seu e-mail para confirmar o endereço antes de entrar.');
      return;
    }
    if(authMode==='resetRequest'){
      const {error}=await supabase.auth.resetPasswordForEmail(email,{redirectTo:new URL('./',window.location.href).toString()});
      if(error)throw error;
      setAuthMessage('Se houver uma conta para esse e-mail, enviaremos o link de recuperação.');
      return;
    }
    const {data:result,error}=await supabase.auth.signInWithPassword({email,password});
    if(error)throw error;
    await handleAuthState(result.session);
  }catch(error){
    const message=authMode==='signup'&&/redirect|url/i.test(error.message)?'O endereço de confirmação ainda precisa ser autorizado nas configurações de autenticação.':authMode==='signin'?'Não foi possível entrar. Confira o e-mail e a senha.':authMode==='signup'?'Não foi possível criar a conta. Confira o endereço de e-mail e tente novamente.':'Não foi possível enviar o link. Confira o endereço de e-mail e tente novamente.';
    setAuthMessage(message,true);
  }finally{submit.disabled=false}
});

el('passwordForm').addEventListener('submit',async event=>{
  event.preventDefault();
  const passwordForm=event.currentTarget;
  const password=passwordForm.elements.newPassword.value;
  if(password!==passwordForm.elements.confirmPassword.value){
    setAuthMessage('As senhas não coincidem.',true);
    return;
  }
  const submit=passwordForm.querySelector('button[type="submit"],button:not([type])');
  submit.disabled=true;
  const {data:result,error}=await supabase.auth.updateUser({password});
  submit.disabled=false;
  if(error){setAuthMessage('Não foi possível atualizar a senha. Tente novamente.',true);return}
  setAuthMode('signin');
  setAuthMessage('Senha atualizada. Carregando sua conta.');
  if(result.user){
    const {data:sessionResult}=await supabase.auth.getSession();
    if(sessionResult.session){authMode='signin';await handleAuthState(sessionResult.session)}
  }
});

el('migrateLocal').onclick=async()=>{
  if(!activeUser||!pendingLocalData)return;
  data=pendingLocalData;
  pendingLocalData=null;
  localStorage.setItem(storage,JSON.stringify(data));
  markPendingCloudSync(true);
  el('localImportPrompt').hidden=true;
  showApp();
  await writeCloudState();
};

el('startEmpty').onclick=async()=>{
  if(!activeUser)return;
  data={...fallback,records:{}};
  pendingLocalData=null;
  el('localImportPrompt').hidden=true;
  localStorage.setItem(storage,JSON.stringify(data));
  markPendingCloudSync(true);
  showApp();
  await writeCloudState();
};

el('signOut').onclick=async()=>{
  el('syncStatus').textContent='Salvando antes de sair…';
  await flushCloudState();
  const {error}=await supabase.auth.signOut();
  if(error){el('syncStatus').textContent='Não foi possível sair. Tente novamente.';return}
};

window.addEventListener('online',()=>{
  updateOfflineNotice();
  if(activeUser&&syncConflict)showSyncConflict();
  else if(activeUser&&syncPending)writeCloudState();
});
window.addEventListener('offline',updateOfflineNotice);
window.addEventListener('beforeinstallprompt',event=>{
  const installButton=el('installApp');
  if(!installButton)return;
  event.preventDefault();
  deferredInstallPrompt=event;
  installButton.hidden=false;
});
const installButton=el('installApp');
if(installButton)installButton.onclick=async()=>{
  if(!deferredInstallPrompt)return;
  deferredInstallPrompt.prompt();
  await deferredInstallPrompt.userChoice;
  deferredInstallPrompt=null;
  installButton.hidden=true;
};
window.addEventListener('appinstalled',()=>{
  deferredInstallPrompt=null;
  if(installButton)installButton.hidden=true;
});

supabase.auth.onAuthStateChange((event,session)=>{
  if(event==='PASSWORD_RECOVERY'){
    authMode='setPassword';
    showAuth();
    setAuthMode('setPassword');
    return;
  }
  setTimeout(()=>{handleAuthState(session)},0);
});

async function initialize(){
  updateOfflineNotice();
  if('serviceWorker' in navigator)navigator.serviceWorker.register('./service-worker.js').catch(()=>{});
  setAuthMode('signin');
  showAuth();
  if(new URLSearchParams(window.location.hash.slice(1)).get('type')==='recovery'){
    setAuthMode('setPassword');
  }
  const {data:result,error}=await supabase.auth.getSession();
  if(error){setAuthMessage('Não foi possível verificar sua sessão. Entre novamente.',true);return}
  if(result.session&&authMode!=='setPassword')await handleAuthState(result.session);
  else if(!result.session)setAuthMessage('Entre ou crie uma conta para acessar seus dados.');
}

initialize();

