export const months = ['Janeiro','Fevereiro','Março','Abril','Maio','Junho','Julho','Agosto','Setembro','Outubro','Novembro','Dezembro'];
const normalize = value => String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim().toUpperCase();
const tags = (doc, name) => [...doc.getElementsByTagNameNS('*',name)];
const first = (doc,name) => tags(doc,name)[0];
const joinText = doc => tags(doc,'t').filter(node=>node.parentElement.localName!=='rPh').map(node=>node.textContent).join('');
const decoder = new TextDecoder();

async function unzip(file) {
  const bytes = await file.arrayBuffer();
  const view = new DataView(bytes);
  let end = bytes.byteLength-22;
  while(end>=Math.max(0,bytes.byteLength-65557) && view.getUint32(end,true)!==0x06054b50) end--;
  if(end<0 || view.getUint32(end,true)!==0x06054b50) throw Error('Arquivo XLSX inválido.');
  const entries = new Map();
  let offset = view.getUint32(end+16,true);
  for(let i=0;i<view.getUint16(end+10,true);i++){
    if(view.getUint32(offset,true)!==0x02014b50) throw Error('Estrutura XLSX inválida.');
    const len=view.getUint16(offset+28,true);
    const path=decoder.decode(new Uint8Array(bytes,offset+46,len));
    entries.set(path,{method:view.getUint16(offset+10,true),size:view.getUint32(offset+20,true),plain:view.getUint32(offset+24,true),local:view.getUint32(offset+42,true)});
    offset+=46+len+view.getUint16(offset+30,true)+view.getUint16(offset+32,true);
  }
  return async path => {
    const e=entries.get(path);
    if(!e) return null;
    if(e.plain>24_000_000) throw Error('Uma aba excede o tamanho de importação.');
    const start=e.local+30+view.getUint16(e.local+26,true)+view.getUint16(e.local+28,true);
    const data=new Uint8Array(bytes,start,e.size);
    if(e.method===0) return decoder.decode(data);
    if(e.method!==8) throw Error('Compressão XLSX incompatível.');
    return new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text();
  };
}
const pathFor = (base,target) => new URL(target,'https://xlsx.invalid/'+base).pathname.slice(1);
const relationFile = path => path.replace(/([^/]+)$/,'_rels/$1.rels');
const number = value => typeof value==='number'&&Number.isFinite(value)?value:null;
const text = value => String(value ?? '').trim();

export async function readWorkbook(file) {
  const entry=await unzip(file);
  const xml=async path => {
    const source=await entry(path);
    if(source===null) return null;
    const document=new DOMParser().parseFromString(source,'application/xml');
    if(first(document,'parsererror')) throw Error('XML da planilha inválido.');
    return document;
  };
  const workbook=await xml('xl/workbook.xml');
  if(!workbook) throw Error('A pasta de trabalho está ausente.');
  const strings=await xml('xl/sharedStrings.xml');
  const shared=strings?tags(strings,'si').map(joinText):[];
  const relations=async path => {
    const doc=await xml(relationFile(path));
    return doc?tags(doc,'Relationship').map(r=>({id:r.getAttribute('Id'),type:r.getAttribute('Type'),path:pathFor(path,r.getAttribute('Target'))})):[];
  };
  const sheetRelations=await relations('xl/workbook.xml');
  const periods={};
  for(const reference of tags(workbook,'sheet')){
    const sheetName=reference.getAttribute('name');
    const title=normalize(sheetName);
    if(!/^CONTROLE \d{4}$/.test(title)&&title!=='DASHBOARD') continue;
    const rel=sheetRelations.find(r=>r.id===reference.getAttribute('r:id'));
    if(!rel) continue;
    const doc=await xml(rel.path);
    const values=new Map();
    for(const cell of tags(doc,'c')){
      const val=first(cell,'v')?.textContent;
      const type=cell.getAttribute('t');
      const value=type==='s'?shared[Number(val)]:type==='inlineStr'?joinText(cell):type==='str'?val:val!=null&&(!type||type==='n')?Number(val):null;
      if(value!=null) values.set(cell.getAttribute('r'),value);
    }
    const comments=new Map();
    for(const r of await relations(rel.path)){
      if(!/\/(comments|threadedComment)$/.test(r.type)) continue;
      const commentDoc=await xml(r.path);
      if(!commentDoc) continue;
      const isThread=r.type.endsWith('/threadedComment');
      for(const c of tags(commentDoc,isThread?'ThreadedComment':'comment').concat(isThread?tags(commentDoc,'threadedComment'):[])){
        const ref=c.getAttribute('ref');
        const body=text(isThread?first(c,'text')?.textContent:joinText(c));
        if(!body || body.startsWith('[Threaded comment]')) continue;
        comments.set(ref,[...new Set([...(comments.get(ref)||[]),body])]);
      }
    }
    if(title==='DASHBOARD'){
      const notes=[];
      for(let row=10;row<=49;row++){
        const label=text(values.get('L'+row)), date=values.get('M'+row);
        if(!label) continue;
        const formattedDate=typeof date==='number'?new Date(Date.UTC(1899,11,30)+Math.round(date*86400000)).toISOString().slice(0,16).replace('T',' '):text(date);
        notes.push([label,formattedDate].filter(Boolean).join(' · '));
      }
      if(notes.length) periods.agenda=notes.join('\n');
      continue;
    }
    const year=title.slice(-4);
    const blocks=[];
    for(const [address,value] of values){
      if(!/^[BF]\d+$/.test(address)||normalize(value)!=='VALORES') continue;
      const column=address[0];
      const start=Number(address.slice(1));
      const [nameCol,valueCol,statusCol]=column==='B'?['A','B','C']:['E','F','G'];
      const get=(col,row)=>values.get(col+row);
      const label=text(get(nameCol,start));
      let index=months.findIndex(month=>normalize(label).split(/[^A-Z]+/).includes(normalize(month)));
      if(index<0&&start===1&&column==='B'&&year!=='2023') index=0;
      if(index<0) continue;
      let end=start+1;
      while(end<start+35&&normalize(get(nameCol,end))!=='TOTAL') end++;
      if(end===start+35) continue;
      const rows=[];
      const rowNotes=[];
      for(let row=start;row<end;row++){
        const note=[...new Set([nameCol,valueCol,statusCol].flatMap(col=>comments.get(col+row)||[]))].join('\n');
        const name=text(get(nameCol,row));
        const val=get(valueCol,row);
        const status=text(get(statusCol,row));
        if(row===start||(!name&&text(val)==='')){
          if(note) rowNotes.push(note);
          continue;
        }
        rows.push({id:crypto.randomUUID(),name:name||'Lançamento '+row,amount:number(val),valueLabel:typeof val==='string'?val:'',status:status||'Falta pagar',description:'',note});
      }
      const find=label=>{
        for(let row=end+1;row<end+6;row++){
          if(normalize(get(nameCol,row))===label) return {value:get(valueCol,row),note:[nameCol,valueCol,statusCol].flatMap(col=>comments.get(col+row)||[]).join('\n')};
          if(normalize(get(valueCol,row))==='VALORES') break;
        }
        return {};
      };
      const salary=find('SALARIO'), ticket=find('TICKET');
      const balance=find('LIQUIDO');
      blocks.push({index,start,period:{items:rows,income:number(salary.value),ticket:number(ticket.value),ticketText:typeof ticket.value==='string'?ticket.value:'',note:[...rowNotes,salary.note,ticket.note,balance.note].filter(Boolean).join('\n\n'),original:{total:number(get(valueCol,end)),balance:number(balance.value)}}});
    }
    blocks.sort((a,b)=>a.start-b.start);
    if(year==='2023') blocks.sort((a,b)=>Number(b.start===48)-Number(a.start===48)||Number(b.start>=64&&b.start<=133)-Number(a.start>=64&&a.start<=133));
    for(const {index,start,period} of blocks){
      const key=year+'-'+index;
      periods[periods[key]?key+'-'+start:key]=period;
    }
  }
  if(!Object.keys(periods).some(key=>/^\d{4}-/.test(key))) throw Error('Nenhum bloco mensal no formato CONTROLE AAAA foi encontrado.');
  const {agenda,...records}=periods;
  return {version:1,records,agenda:agenda||''};
}
