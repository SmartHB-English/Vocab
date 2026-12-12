import { randomId } from './random-id.mjs';
import { doc, getDoc, runTransaction, setDoc, collection, getDocs } from 'firebase/firestore';
import { TableStore } from './table-store.mjs';
import { createRuntime } from './legacy-runtime.mjs';
import { pack, unpack, publicTable, tableMetadata, sheetId } from './store-codec.mjs';
import { createDatasetDocuments } from './dataset-model.mjs';
import { 휴지통이름, 휴지통공개, 자료읽기, 칸고치기, 줄지우기, 되살리기, 휴지통비우기 } from './table-edit.mjs';
import { 비서표함수 } from './assistant-tables.mjs';

export const digest = async text => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))), b => b.toString(16).padStart(2, '0')).join('');
const jsonResult = result => result === undefined ? undefined : JSON.parse(JSON.stringify(result));
// 푸시 전송 · 그림 파일은 Cloud Functions(functions/src/index.mjs aux)가 한다 — 예전엔 Apps Script 창구였다.
const auxUrl = 'https://asia-northeast3-smarthb-vocab-20261007.cloudfunctions.net/aux';
async function auxiliary(user, fn, args) {
  const response = await fetch(auxUrl, {method:'POST', headers:{'Content-Type':'application/json', Authorization:'Bearer '+await user.getIdToken()}, body:JSON.stringify({fn,args})});
  const reply = await response.json().catch(() => null);
  if (!reply?.ok) throw new Error(reply?.메시지 || '서버가 답하지 않았습니다');
  return reply.값;
}
// 쓰기 거래가 이 코드로 끝나면 다툼(여럿이 같은 표를 동시에) 이거나 잠깐 끊긴 것이다 — 같은 요청번호로 다시 보내도 된다.
// 그 밖(권한 · 엔진이 던진 오류 · 「자료가 커서」 …)은 다시 보내도 같으니 표시하지 않는다.
const 다시보낼코드 = new Set(['aborted','failed-precondition','unavailable','deadline-exceeded','resource-exhausted']);
const 요청번호꼴 = /^[0-9A-Za-z-]{8,80}$/;
// 덧붙임 조각 — 반 전체가 동시에 내도 기록 표 한 장을 두고 다투지 않게, 줄을 뒤에 붙이기만 한 제출은
// 본체(tables/{표})를 다시 쓰지 않고 tables/{표}/appends/{조각} 문서 하나만 새로 만든다 (meta/catalog 도 안 건드린다).
// · 읽을 때 본체 뒤에 조각을 이름(=시각_요청번호) 차례로 붙여 한 표로 올린다
// · 본체를 통째로 다시 쓸 때는 읽은 조각이 본체에 들어간다 — 선생님이면 그 조각을 지우고,
//   학생은 조각을 못 지우므로(규칙) 본체의 「합친조각」 에 이름을 적어 두 번 붙지 않게 한다
// · 선생님이 들어올 때 조각이 조각모을수 이상이면 본체로 합치고 비운다
// 엔진(Code.gs)은 모른다 — appendRow 를 그대로 쓰고, 덧붙이기만 했는지는 table-store 가 가린다.
const 조각표들 = ['기록', '문장기록'];
// 곁표 — 학생이 숙제를 낼 때 기록 조각과 함께 본체를 다시 쓰는 작은 표 (알 키우기의 펫 표).
// 기록 본체는 그대로 두고 조각 하나 + 곁표 본체 + 목록(catalog)만 한 거래로 쓴다.
// 규칙이 곁표 쓰기를 막으면(규칙이 아직 안 올라감) 곁표 바뀐 것은 버리고 기록 조각만 쓴다 — 숙제 제출이 먼저다.
// 다툼 · 끊김은 다른 쓰기와 똑같이 「다시 보내도 됨」 을 달아 던진다 — 화면(api-client)이 같은 요청번호로 다시 보낸다.
// 학생 로그인도 곁표는 같이 읽는다 (홈에 알을 바로 그리려고).
const 곁표들 = ['펫'];
const 곁뺀답 = answer => { if (!answer || typeof answer !== 'object') return answer; const { 펫, 자랐나, 부화했나, ...나머지 } = answer; return 나머지; };
const 조각모을수 = 50;
const 조각경로 = id => `tables/${id}/appends`;
const 조각붙이기 = (table, pieces) => {
  let last = Math.max(0, ...Object.entries(table.cells).filter(([,c]) => c.value !== '' && c.value != null).map(([k]) => Number(k.split(':')[0])));
  for (const piece of pieces) for (const row of unpack(piece.data.rows)) {
    const r = ++last;
    for (const [column, cell] of Object.entries(row)) { table.cells[`${r}:${column}`] = cell; table.maxColumns = Math.max(table.maxColumns ?? 26, Number(column)); }
    table.maxRows = Math.max(table.maxRows ?? 1000, r);
  }
};
const privileged = role => role === 'teacher' || role === 'bridge';
// 선생님 「자료」 탭 — 엔진(Code.gs)을 거치지 않고 표를 바로 고친다. 답은 날짜를 지키려고 pack 한 글로 준다.
// 하다가 걸리면(그 사이 줄이 바뀜 등) 표를 건드리기 전에 {ok:false} 로 돌아온다 — 그때는 저장하지 않는다.
const 자료함수 = {__자료읽기:자료읽기, __자료고치기:칸고치기, __자료지우기:줄지우기, __자료되살리기:되살리기, __휴지통비우기:휴지통비우기};
// bridge(Cloud Functions)만 부르는 엔진 길 — 열린기능_ 에 없다. __예약알림 · __예약숙제 · __알림거리 는 푸시비밀키를 싣고 오니 journal 에는 빼고 적는다
const 다리함수 = {__월시상:engine=>engine.monthly(), __예약알림:(engine,args)=>engine.scheduledNotices(args[0]), __예약숙제:(engine,args)=>engine.scheduledHomework(args[0]), __죽은구독지우기:(engine,args)=>engine.dropDeadPushes(args[0]),
  __알림거리:(engine,args)=>engine.noticeTargets(args[0],args[1],args[2],args[3]), __알림기록쓰기:(engine,args)=>engine.writeNoticeLog(args[0]),
  __비서:(engine,args)=>engine.assistant(String(args[0]??''),Array.isArray(args[1])?args[1]:[])};
const 다리만 = ['__예약알림','__예약숙제','__죽은구독지우기','__알림거리','__알림기록쓰기','__비서'];
const 적을답 = (fn,answer) => ['__예약알림','__예약숙제','__알림거리'].includes(fn)&&answer&&answer.푸시비밀키 ? {...answer,푸시비밀키:'(뺌)'} : answer;
// 비서 문 가운데 표를 치우는 것들(옛숙제정리 · 숙제예약정리 · 숙제지우기 · 숙제예약지우기 · 단어장지우기)은 엔진으로 안 보내고 여기서 줄지우기(휴지통) 길로 — 저장은 __자료지우기 와 같다.
// 이름 목록은 services/assistant-names.mjs 한 곳. 답은 그대로 준다 (날짜는 글로 바꿔 둔다)
const 비서표하기 = (일,store,args,how) => { try { return 일(store,Array.isArray(args[1])?args[1]:[],how); } catch(e) { if(e instanceof Error&&!e.code?.startsWith?.('permission'))return {ok:false,충돌:e.code==='충돌',메시지:e.message}; throw e; } };
const 비서표이름 = {옛숙제정리:'숙제',숙제예약정리:'숙제예약',숙제지우기:'숙제',숙제예약지우기:'숙제예약',단어장지우기:'단어장목록'};
// 단어장지우기 미리보기는 이 넷만 읽는다 — 단어 표(단어장마다 200~500줄)는 지울 때만. 단어 수는 목록(catalog)의 줄 수로 센다
const 단어장미리표 = ['단어장목록','학생','숙제','숙제예약'];
const 자료하기 = (일,store,args,how) => { try { return {ok:true,자료:pack(일(store,args[0]??{},how))}; } catch(e) { if(e instanceof Error&&!e.code?.startsWith?.('permission'))return {ok:false,충돌:e.code==='충돌',메시지:e.message}; throw e; } };

export class FirestoreRepository {
  constructor(db, dataset, identity) { this.db = db; this.dataset = dataset; this.identity = identity; this.cache = new Map(); this.parentCache = null; this.auxiliary = (fn,args) => auxiliary(this.identity.user,fn,args); }
  ref(path) { return doc(this.db, `vocabDatasets/${this.dataset}/${path}`); }
  async catalog(reader = ref => getDoc(ref)) {
    const d = await reader(this.ref('meta/catalog'));
    if (!d.exists()) throw new Error('자료 이관 준비가 끝나지 않았습니다.');
    return d.data();
  }
  async load(catalog, reader, { publicOnly = false, fresh = false, also = [], only = null } = {}) {
    const role = this.identity.role;
    const appends = new Map();
    const tables = await Promise.all(catalog.tables.map(async meta => {
      const isPublic = ['학생','설정','단어장목록','공지'].includes(meta.name) || meta.name.startsWith('단어_');
      if (publicOnly && !isPublic && !also.includes(meta.name)) return null;
      if (only && !only(meta.name)) return null;
      const id = sheetId(meta.name), version = meta.version;
      const fetchData = async (section, expected) => {
        const key = section + '/' + id;
        const cached = this.cache.get(key);
        if (!fresh && cached?.version === expected) return cached;
        const d = await reader(this.ref(key));
        if (!d.exists()) throw new Error('자료 일부를 불러오지 못했습니다. 새로고침 후 다시 해 주세요.');
        const data = d.data();
        if (!fresh) this.cache.set(key, data);
        return data;
      };
      const fetchPayload = async (section, expected) => unpack((await fetchData(section, expected)).payload);
      const main = await fetchData('tables',version);
      const table = unpack(main.payload);
      if (조각표들.includes(meta.name)) {
        // 거래 안(fresh)에서는 목록만 밖에서 얻고 조각마다 거래로 다시 읽는다 — 합치는 사이 지워진 조각이 있으면 거래가 다시 돈다
        const pieces = await this.조각들(id, fresh ? reader : null);
        const merged = new Set(main.합친조각 ?? []);
        조각붙이기(table, pieces.filter(p => !merged.has(p.id)));
        appends.set(meta.name, pieces.map(p => p.id));
      }
      if (privileged(role) && (['학생','설정'].includes(meta.name) || (meta.name===휴지통이름 && meta.secretVersion))) {
        const secret = await fetchPayload('secrets',meta.secretVersion);
        Object.assign(table.cells, secret.cells);
      }
      return table;
    }));
    const store = new TableStore(tables.filter(Boolean));
    store.appends = appends;
    // Reconstruct only the currently authenticated user's legacy credential columns.
    if (this.identity.role === 'student' && this.identity.pin !== undefined) {
      const s = store.getSheetByName('학생');
      if (s) s.cells[`${this.identity.row}:3`] = {value:this.identity.pin,note:'',format:'General'};
    }
    if (this.identity.role === 'parent') {
      const s = store.getSheetByName('학생');
      if (s) s.cells[`${this.identity.row}:9`] = {value:this.identity.token,note:'',format:'General'};
    }
    return store;
  }
  async 조각들(id, reader = null) {
    const listed = (await getDocs(collection(this.db, `vocabDatasets/${this.dataset}/${조각경로(id)}`))).docs.map(d => ({id:d.id, data:d.data()}));
    const pieces = reader
      ? (await Promise.all(listed.map(async p => { const d = await reader(this.ref(`${조각경로(id)}/${p.id}`)); return d.exists() ? {id:p.id, data:d.data()} : null; }))).filter(Boolean)
      : listed;
    return pieces.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  }
  // 선생님이 들어올 때 — 조각이 쌓였으면 본체로 합친다. 못 해도 로그인은 막지 않는다 (다음에 또 한다)
  async 조각정리() {
    const catalog = await this.catalog();
    let 수 = 0;
    for (const meta of catalog.tables) if (조각표들.includes(meta.name)) 수 = Math.max(수, (await this.조각들(sheetId(meta.name))).length);
    if (수 < 조각모을수) return null;
    return this.call('__조각합치기', []);
  }
  async grant(credentialId, proof) {
    const user = this.identity.user;
    await setDoc(doc(this.db,`sessions/${user.uid}`),{dataset:this.dataset,credentialId,proof});
  }
  async studentLogin(name, pin) {
    const catalog = await this.catalog();
    const identities = catalog.identities;
    const exact = String(name ?? '').trim();
    const match = identities.find(i => i.name === exact) ?? identities.find(i => i.name.replace(/\s/g,'') === exact.replace(/\s/g,''));
    if (!match) return {ok:false,메시지:'명단에 없는 이름이에요. 선생님께 말씀드리세요.'};
    const cleanPin = String(pin ?? '').trim();
    try { await this.grant(match.id,await digest(cleanPin)); }
    catch (e) { if (e.code === 'permission-denied') return {ok:false,메시지:'비밀번호가 달라요.'}; throw e; }
    Object.assign(this.identity,{role:'student',credentialId:match.id,row:match.row,name:match.name,pin:cleanPin});
    const store = await this.load(catalog, ref=>getDoc(ref),{publicOnly:true,also:곁표들});
    return jsonResult(createRuntime(store).call('로그인',[name,pin]));
  }
  async teacherLogin(pin) {
    try { await this.grant('teacher',await digest(String(pin ?? '').trim())); }
    catch (e) { if (e.code === 'permission-denied') return {ok:false}; throw e; }
    Object.assign(this.identity,{role:'teacher',pin:String(pin ?? '').trim()});
    try { await this.조각정리(); } catch (e) { console.warn('기록 조각 합치기를 다음으로 미룹니다', e); }
    try { await this.call('학부모토큰채우기',[String(pin ?? '').trim()]); } catch (e) { console.warn('학부모 토큰 채우기를 다음으로 미룹니다', e); }
    // 번호가 빈 아이에게만 학생번호 — 채울 아이가 없으면 아무것도 안 쓴다(저장도 안 한다)
    try { await this.call('학생번호채우기',[String(pin ?? '').trim()]); } catch (e) { console.warn('학생번호 채우기를 다음으로 미룹니다', e); }
    return {ok:true};
  }
  // 학부모 — 아이 이름 + 아이 비번. 비번으로 그 아이 자격을 세우고, 그 자격 문서(credentials/{id})의 parentToken 만 읽어 돌려준다.
  // 자료는 주지 않는다 — 화면이 받은 토큰으로 학부모보기 를 부른다 (나가는 문은 하나).
  // 학생 자격으로는 학생 표의 토큰 칸(secrets)을 못 읽고 새로 적지도 못한다. 그래서 토큰은 선생님이 들어올 때
  // 엔진의 학부모토큰채우기 가 빈 아이마다 만들어 두고, 자격 문서에 같이 적힌다 (dataset-model).
  // 틀렸을 때 까닭(명단에 없음 · 비번 다름)은 가리지 않는다.
  async parentPinLogin(name, pin) {
    const 틀림 = {ok:false,메시지:'이름이나 비밀번호가 맞지 않습니다.'};
    const cleanPin = String(pin ?? '').trim();
    if (!cleanPin) return 틀림;
    const identities = (await this.catalog()).identities;
    const exact = String(name ?? '').trim();
    const match = identities.find(i => i.name === exact) ?? identities.find(i => i.name.replace(/\s/g,'') === exact.replace(/\s/g,''));
    if (!exact || !match) return 틀림;
    try { await this.grant(match.id,await digest(cleanPin)); }
    catch (e) { if (e.code === 'permission-denied') return 틀림; throw e; }
    const 준비중 = {ok:false,메시지:'학부모 화면을 준비하고 있어요. 내일 다시 해 보시거나 선생님께 말씀해 주세요.'};
    let own;
    // 규칙(자기 자격 문서 읽기)이 아직 안 올라갔으면 여기서 거절된다 — 연결 문제처럼 보이지 않게 준비 중으로
    try { own = await getDoc(this.ref(`credentials/${match.id}`)); }
    catch (e) { if (e.code === 'permission-denied') return 준비중; throw e; }
    const token = String((own.exists() && own.data().parentToken) || '').toLowerCase();
    if (!/^[0-9a-f]{32,128}$/.test(token)) return 준비중;
    return {ok:true,토큰:token};
  }
  async parentLogin(token) {
    const clean = String(token ?? '').trim().toLowerCase();
    if (!/^[0-9a-f]{32,128}$/.test(clean)) return false;
    const link = await getDoc(this.ref(`links/${clean}`));
    if (!link.exists()) return false;
    const data = link.data();
    await this.grant(data.credentialId,await digest(clean));
    Object.assign(this.identity,{role:'parent',token:clean,row:data.row,name:data.name,credentialId:data.credentialId});
    return true;
  }
  async call(fn,args,{요청번호,다시보냄=false}={}) {
    // 요청번호는 부름이 시작될 때 한 번 정한다. 화면(api-client)이 밀려서 다시 보낼 때 같은 번호를 넘기므로
    // 먼저 보낸 것이 실은 들어갔으면 journal 영수증이 그 답을 돌려준다 — 두 번 저장되지 않는다.
    const requestId = String(this.identity.user?.uid ?? '')+'_'+(요청번호꼴.test(String(요청번호??''))?요청번호:randomId());
    if (fn === '로그인') return this.studentLogin(...args);
    if (fn === '선생님로그인') return this.teacherLogin(...args);
    if (fn === '학부모로그인') return this.parentPinLogin(...args);
    if (fn === '학부모보기') {
      if (!await this.parentLogin(args[0])) return {ok:false,메시지:'링크가 맞지 않습니다. 선생님께 문의해 주세요.'};
    }
    const 비서표 = fn === '__비서' && Object.prototype.hasOwnProperty.call(비서표함수,String(args[0]??'')) ? String(args[0]) : '';
    const 자료일 = 자료함수[fn] || (비서표 ? 비서표함수[비서표] : null);
    if (자료함수[fn] && this.identity.role !== 'teacher') return {ok:false,메시지:'선생님만 할 수 있어요.'};
    if (fn === '__조각합치기' && !privileged(this.identity.role)) return {ok:false,메시지:'선생님만 할 수 있어요.'};
    if (다리만.includes(fn) && this.identity.role !== 'bridge') return {ok:false,메시지:'예약 알림 함수만 부를 수 있어요.'};
    const 누가 = 비서표 ? '비서' : '선생님 · '+String(this.identity.user?.uid??'').slice(0,6);
    // 3일 체험 — 로그인 없이(역할 없음) 「체험 」 단어장만 읽는다. 단어장목록 · 설정 · 체험 단어장 표만 읽어 서버를 덜 쓴다
    const 체험단어 = fn === '단어가져오기' && !this.identity.role && String(args[0] ?? '').startsWith('체험 ');
    const publicOnly = (['시작정보','푸시공개키','공지가져오기'].includes(fn) || 체험단어) && !this.identity.role;
    // 다시 보낸 것이면 먼저 영수증부터 — 먼저 것이 들어갔는데 다시 계획하면 「이미 봤습니다」 처럼 다른 답이 나온다
    if (다시보냄 && this.identity.user) {
      const receipt = await getDoc(this.ref(`journal/${requestId}`));
      if (receipt.exists()) return unpack(receipt.data().result);
    }
    const catalog = await this.catalog();
    if(fn==='학부모보기' && this.parentCache?.token===this.identity.token && this.parentCache.revision===catalog.revision && this.parentCache.until>Date.now()) {
      const value=this.parentCache.value; return args[1]?{ok:true,이름:value.이름,안낸수:value.안낸수}:jsonResult(value);
    }
    if(fn==='푸시전송'||fn==='알림보내기'||['체험목록','체험고치기','체험지우기'].includes(fn)) return this.auxiliary(fn,args);
    const 단어장미리 = 비서표 === '단어장지우기' && !(Array.isArray(args[1]) && args[1][1]);
    const 줄수 = name => catalog.tables.find(t=>t.name===name)?.lastRow;
    const store = await this.load(catalog,ref=>getDoc(ref),{publicOnly,only:체험단어?(name=>['단어장목록','설정'].includes(name)||name.startsWith('단어_체험 ')):단어장미리?(name=>단어장미리표.includes(name)):null});
    const started = Date.now();
    const ids = [];
    const imageOperation=['그림올리기','그림여러개'].includes(fn);
    let planningImages=imageOperation; const images=new Map();
    const saveImage=(...job)=>{
      const key=JSON.stringify(job);
      if(planningImages){if(!images.has(key))images.set(key,{job});return 'image-upload-planned:'+images.size;}
      const cached=images.get(key);if(!cached)throw new Error('자료가 변경되었습니다. 다시 시도해 주세요.');
      if(cached.error)throw cached.error;return cached.url;
    };
    const execute = current => {
      let index = 0;
      const uuid = () => { const i=index++; return ids[i] ?? (ids[i]=randomId()); };
      if (비서표) return 비서표하기(자료일,current,args,{지금:started,번호:uuid,줄수});
      if (자료일) return 자료하기(자료일,current,args,{지금:started,누가,번호:uuid});
      if (fn === '__조각합치기') {
        let 합친 = 0;
        for (const name of 조각표들) { const n = current.appends?.get(name)?.length ?? 0; if (n) { current.getSheetByName(name).dirty = true; 합친 += n; } }
        return {ok:true,합친};
      }
      const engine = createRuntime(current,{effects:{saveImage:imageOperation?saveImage:undefined},now:()=>started,uuid});
      const answer = 다리함수[fn] ? 다리함수[fn](engine,args) : engine.call(fn,args);
      // 자격 문서에 학부모 토큰을 적기 시작한 뒤(부모열쇠) 처음 한 번은, 채울 아이가 없어도 학생 표를 다시 묶는다
      if (fn==='학부모토큰채우기' && answer?.ok && !catalog.부모열쇠 && current.getSheetByName('학생')) current.getSheetByName('학생').dirty = true;
      return answer;
    };
    const result = execute(store);
    if(imageOperation){planningImages=false;for(const cached of images.values()){try{cached.url=await this.auxiliary('__그림파일',[args[0],...cached.job]);}catch(error){cached.error=error;}}}
    if (자료일 && !result.ok) return result;
    if (!store.deleted.size && !store.getSheets().some(s=>s.dirty)) return jsonResult(result);
    const dirty = store.getSheets().filter(s=>s.dirty);
    const 붙인표 = !자료일 && !store.deleted.size ? dirty.filter(s=>조각표들.includes(s.name) && s.appendedRows()) : [];
    let appendRows = 붙인표.length === 1 && dirty.length === 1 ? 붙인표[0].appendedRows() : null;
    let 줄답 = result;
    if (붙인표.length === 1 && dirty.length > 1 && dirty.every(s=>s===붙인표[0] || 곁표들.includes(s.name))) {
      try { return await this.곁쓰기(fn, 붙인표[0].name, execute, requestId, started); }
      catch (error) {
        if (error?.code !== 'permission-denied') { if (다시보낼코드.has(error?.code)) error.다시보내도됨 = true; throw error; }
        console.warn('곁표(' + 곁표들.join(',') + ')에 못 써서 기록만 남깁니다', error);
        appendRows = 붙인표[0].appendedRows(); 줄답 = 곁뺀답(result);
      }
    }
    if (appendRows) {
      // 줄을 뒤에 붙이기만 했다 — 본체 · 목록(catalog)은 그대로 두고 조각 문서 하나만 새로 만든다. 남과 다툴 문서가 없다
      const name = 붙인표[0].name, pieceId = String(started).padStart(15,'0')+'_'+requestId;
      return runTransaction(this.db,async transaction => {
        const oldReceipt = await transaction.get(this.ref(`journal/${requestId}`));
        if (oldReceipt.exists()) return unpack(oldReceipt.data().result);
        const answer = jsonResult(줄답);
        transaction.set(this.ref(`${조각경로(sheetId(name))}/${pieceId}`),{name,rows:pack(appendRows),actor:this.identity.user.uid,at:started});
        transaction.set(this.ref(`journal/${requestId}`),{actor:this.identity.user.uid,fn,result:pack(answer),changes:[name],at:started,조각:pieceId});
        return answer;
      }).catch(error => { if (다시보낼코드.has(error?.code)) error.다시보내도됨 = true; throw error; });
    }
    return runTransaction(this.db,async transaction => {
      const oldReceipt = await transaction.get(this.ref(`journal/${requestId}`));
      if (oldReceipt.exists()) return unpack(oldReceipt.data().result);
      const currentCatalog = await this.catalog(ref=>transaction.get(ref));
      const current = await this.load(currentCatalog,ref=>transaction.get(ref),{fresh:true});
      const originalTables = current.export();
      const answer = jsonResult(execute(current));
      if (자료일 && !answer.ok) return answer;   // 계획 뒤 거래 사이에 누가 그 줄을 고쳤다 — 아무것도 안 쓴다
      const compiled = current.getSheetByName('학생')?.dirty || current.getSheetByName('설정')?.dirty ? await createDatasetDocuments(current,{digest,previousIdentities:currentCatalog.identities}) : null;
      const before = new Map(currentCatalog.tables.map(t=>[t.name,t]));
      const changes = [];
      const tables = current.getSheets();
      const nextMetadata = [];
      for (let position=0;position<tables.length;position++) {
        const table=tables[position];
        if (!table.dirty) { nextMetadata.push(before.get(table.name)); continue; }
        const full=table.export(), visible=full.name===휴지통이름?휴지통공개(full):publicTable(full), payload=pack(visible);
        if (new TextEncoder().encode(payload).length > 850000) throw new Error('자료가 커서 나누어 저장해야 합니다.');
        const version=await digest(payload), meta={...tableMetadata(full,position),version};
        // 읽은 조각은 이제 본체 안에 있다 — 선생님은 지우고, 학생은 「합친조각」 에 적는다
        const pieces = 조각표들.includes(full.name) ? (current.appends?.get(full.name) ?? []) : null, 지울수 = privileged(this.identity.role);
        transaction.set(this.ref(`tables/${sheetId(full.name)}`),{payload,version,name:full.name,public:['학생','설정','단어장목록','공지'].includes(full.name)||full.name.startsWith('단어_'),...(pieces?{합친조각:지울수?[]:pieces}:{})});
        if (pieces && 지울수) for (const pieceId of pieces) transaction.delete(this.ref(`${조각경로(sheetId(full.name))}/${pieceId}`));
        if ((['학생','설정'].includes(full.name) || full.name===휴지통이름) && privileged(this.identity.role)) {
          const secret={name:full.name,cells:Object.fromEntries(Object.entries(full.cells).filter(([key,c])=>pack(c)!==pack(visible.cells[key])))};
          const secretPayload=pack(secret), secretVersion=await digest(secretPayload);
          transaction.set(this.ref(`secrets/${sheetId(full.name)}`),{payload:secretPayload,version:secretVersion});
          meta.secretVersion=secretVersion;
        } else if(before.get(full.name)?.secretVersion) meta.secretVersion=before.get(full.name).secretVersion;
        nextMetadata.push(meta); changes.push(full.name);
        transaction.set(this.ref(`journal/${requestId}/tables/${sheetId(full.name)}`),{payload:pack(full)});
      }
      for (const name of current.deleted) if (!tables.some(t=>t.name===name)) {
        transaction.delete(this.ref(`tables/${sheetId(name)}`)); changes.push(name);
      }
      transaction.set(this.ref('meta/catalog'),{...currentCatalog,tables:nextMetadata,revision:fn==='학부모보기'?currentCatalog.revision:requestId,identities:compiled?.identities??currentCatalog.identities,
        ...(compiled && privileged(this.identity.role) ? {부모열쇠:true} : {})});
      if(compiled && privileged(this.identity.role)) {
        for(const [path,data] of compiled.documents) if(path.startsWith('credentials/')||path.startsWith('links/')) transaction.set(this.ref(path),data);
        const nextPaths=new Set(compiled.documents.keys());
        for(const identity of currentCatalog.identities) {
          if(!nextPaths.has('credentials/'+identity.id)) transaction.delete(this.ref('credentials/'+identity.id));
          if(!nextPaths.has('credentials/parent-'+identity.id)) transaction.delete(this.ref('credentials/parent-'+identity.id));
        }
        const students=originalTables.find(t=>t.name==='학생');
        for(const [key,cell] of Object.entries(students?.cells??{})) {
          if(!key.endsWith(':9')) continue;
          const token=String(cell.value??'').trim().toLowerCase();
          if(/^[0-9a-f]{32,128}$/.test(token)&&!nextPaths.has('links/'+token)) transaction.delete(this.ref('links/'+token));
        }
      }
      // 「자료」 탭의 고치기·지우기·되살리기는 누가 · 어느 표 를 따로 적는다 — 바꾸기 전과 후는 result 안에 (전 · 후 · 지운 줄 · 되살린 줄)
      transaction.set(this.ref(`journal/${requestId}`),{actor:this.identity.user.uid,fn,result:pack(적을답(fn,answer)),changes,at:started,...(자료일?{누가,표:비서표?비서표이름[비서표]:String(args[0]?.표??휴지통이름)}:{})});
      this.cache.clear();
      if(fn==='학부모보기'&&!args[1]&&answer?.ok)this.parentCache={token:this.identity.token,revision:currentCatalog.revision,until:started+60000,value:answer};
      return answer;
    }).catch(error => { if (다시보낼코드.has(error?.code)) error.다시보내도됨 = true; throw error; });
  }
  // 기록 조각 하나 + 곁표 본체 + 목록 — 한 거래. 목록을 거래로 읽으므로 표마다 버전이 맞는다(곁표가 바뀌면 목록도 바뀐다) — 표는 캐시로 읽어도 된다.
  // 거래 안에서 엔진을 다시 돌린다: 그 사이 다른 아이가 곁표를 고쳤어도 새 표 위에서 센다.
  async 곁쓰기(fn, name, execute, requestId, started) {
    const pieceId = String(started).padStart(15,'0')+'_'+requestId;
    return runTransaction(this.db,async transaction => {
      const oldReceipt = await transaction.get(this.ref(`journal/${requestId}`));
      if (oldReceipt.exists()) return unpack(oldReceipt.data().result);
      const currentCatalog = await this.catalog(ref=>transaction.get(ref));
      const current = await this.load(currentCatalog,ref=>getDoc(ref));
      const answer = jsonResult(execute(current));
      const rows = current.getSheetByName(name)?.appendedRows();
      if (current.deleted.size || !rows || current.getSheets().some(s=>s.dirty && s.name!==name && !곁표들.includes(s.name)))
        throw Object.assign(new Error('자료가 변경되었습니다. 다시 시도해 주세요.'),{code:'aborted'});
      transaction.set(this.ref(`${조각경로(sheetId(name))}/${pieceId}`),{name,rows:pack(rows),actor:this.identity.user.uid,at:started});
      const before = new Map(currentCatalog.tables.map(t=>[t.name,t]));
      const tables = current.getSheets(), nextMetadata = [], changes = [name];
      for (let position=0;position<tables.length;position++) {
        const table=tables[position];
        if (!table.dirty || table.name===name) { nextMetadata.push(before.get(table.name)); continue; }
        const full=table.export(), payload=pack(publicTable(full));
        if (new TextEncoder().encode(payload).length > 850000) throw new Error('자료가 커서 나누어 저장해야 합니다.');
        const version=await digest(payload);
        transaction.set(this.ref(`tables/${sheetId(full.name)}`),{payload,version,name:full.name,public:false});
        transaction.set(this.ref(`journal/${requestId}/tables/${sheetId(full.name)}`),{payload:pack(full)});
        nextMetadata.push({...tableMetadata(full,position),version}); changes.push(full.name);
      }
      transaction.set(this.ref('meta/catalog'),{...currentCatalog,tables:nextMetadata,revision:requestId});
      transaction.set(this.ref(`journal/${requestId}`),{actor:this.identity.user.uid,fn,result:pack(answer),changes,at:started,조각:pieceId});
      return answer;
    });
  }
}
