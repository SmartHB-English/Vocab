// 3일 체험 — 학생 화면 쪽. 체험부르기_ (index.html) 와, 로그인 없는 손님이 「체험 」 단어장만 좁게 읽는 저장소 길.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { register } from 'node:module';
import { TableStore } from '../services/table-store.mjs';
import { createDatasetDocuments } from '../services/dataset-model.mjs';
import { fakeDb } from './helpers/fake-firestore.mjs';

const 흉내 = new URL('./helpers/fake-firestore.mjs', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(
  `export async function resolve(s, c, n) { return s === 'firebase/firestore' ? { url: ${JSON.stringify(흉내)}, shortCircuit: true } : n(s, c); }`));
const { FirestoreRepository, digest } = await import('../services/firestore-repository.mjs');

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const 블록 = html.slice(html.indexOf('var 체험주소_ = '), html.indexOf('function 자동로그인_(){'));

function 화면({ 답 } = {}) {
  const 저장 = new Map(), 부른 = [], 꼴 = new Set();
  const 판 = {
    console, JSON, Math, Date, Number, String, Promise,
    localStorage: { getItem: k => (저장.has(k) ? 저장.get(k) : null), setItem: (k, v) => 저장.set(k, String(v)), removeItem: k => 저장.delete(k) },
    document: { documentElement: { classList: { add: c => 꼴.add(c), remove: c => 꼴.delete(c) } }, createElement: () => ({}) },
    $: () => null, esc: s => String(s),
    fetch: async (url, o) => { 부른.push([url, JSON.parse(o.body)]); return { json: async () => 답 }; },
  };
  vm.createContext(판);
  vm.runInContext(블록, 판);
  return { 판, 저장, 부른, 꼴, 부르기: (fn, ...a) => 판.체험부르기_(fn, a) };
}
const 열림 = (더 = {}) => ({ ok: true, 아이디: '체험1234', 이름: '김체험', 학년: '중학생', 학년구분: '중등', 단어장: '체험 중학생',
  하루몫: 20, 단어수: 60, 유형: '스펠링', 시작: 0, 끝날때: 9e15, 몇째날: 1, 지금: 0, 연락처: '010-7760-4758', ...더 });

test('체험 아이디로 로그인하면 함수 trial 의 「열기」 를 부르고, 원생 로그인 답과 같은 꼴로 돌려준다', async () => {
  const h = 화면({ 답: 열림() });
  const r = await h.부르기('로그인', ' 체험1234 ', '5678');
  assert.equal(h.부른[0][0], 'https://asia-northeast3-smarthb-vocab-20261007.cloudfunctions.net/trial');
  assert.deepEqual(h.부른[0][1], { fn: '열기', args: [{ 아이디: '체험1234', 비번: '5678' }] });
  assert.equal(r.ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(r.학생)), { 이름: '김체험', 학년구분: '중등', 체험: true });
  assert.deepEqual(JSON.parse(JSON.stringify(r.단어장목록.map(b => [b.이름, b.개수, b.레슨]))), [['체험 중학생', 60, 20]]);
  assert.equal(r.펫, null);
  assert.ok(h.꼴.has('trial'));
});

test('끝난 체험 · 틀린 비번은 서버 말을 그대로 보여 준다', async () => {
  const h = 화면({ 답: { ok: false, 끝남: true, 메시지: '체험이 끝났어요. 계속하려면 학원에 문의해 주세요 010-7760-4758' } });
  const r = await h.부르기('로그인', '체험1234', '0000');
  assert.equal(r.ok, false);
  assert.match(r.메시지, /010-7760-4758/);
  assert.ok(!h.꼴.has('trial'));
});

test('원생 이름으로 로그인하면 체험이 꺼지고 원래 길(null)로 간다', async () => {
  const h = 화면({ 답: 열림() });
  await h.부르기('로그인', '체험1234', '5678');
  assert.equal(h.부르기('로그인', '홍길동', '1111'), null);
  assert.equal(h.판.체험_, null);
  assert.equal(h.부르기('숙제가져오기', '홍길동'), null, '원생은 서버로');
});

test('오늘 몫 — 둘째 날이면 21~40, 체험 숙제 하나만. 숙제로 다 풀면 그 기기에 완료로 남는다', async () => {
  const h = 화면({ 답: 열림({ 몇째날: 1 }) });
  await h.부르기('로그인', '체험1234', '5678');
  const [숙] = await h.부르기('숙제가져오기', '김체험');
  assert.deepEqual([숙.단어장, 숙.시작, 숙.끝, 숙.유형, 숙.종류, 숙.완료], ['체험 중학생', 21, 40, '스펠링', '당일', false]);
  const 저장 = await h.부르기('결과저장', { 숙제여부: true, 단어장: '체험 중학생', 범위: '21~40', 점수: 85 });
  assert.deepEqual(JSON.parse(JSON.stringify(저장)), { ok: true, 체험: true });
  const [다시] = await h.부르기('숙제가져오기', '김체험');
  assert.deepEqual([다시.완료, 다시.점수], [true, 85]);
});

test('셋째 날 몫은 단어 수에서 자른다 · 저학년은 하루 10', async () => {
  const h = 화면({ 답: 열림({ 단어장: '체험 저학년', 하루몫: 10, 단어수: 30, 유형: '뜻 고르기', 몇째날: 2 }) });
  await h.부르기('로그인', '체험1234', '5678');
  const [숙] = await h.부르기('숙제가져오기', '김체험');
  assert.deepEqual([숙.시작, 숙.끝, 숙.유형], [21, 30, '뜻 고르기']);
});

test('체험 중 — 체험 단어장 · 시작정보만 서버로, 나머지는 빈손 · 모르는 기능은 막는다', async () => {
  const h = 화면({ 답: 열림() });
  await h.부르기('로그인', '체험1234', '5678');
  assert.equal(h.부르기('단어가져오기', '체험 중학생'), null);
  assert.equal(h.부르기('시작정보'), null);
  assert.deepEqual(JSON.parse(JSON.stringify(await h.부르기('단어가져오기', '600-1'))), [], '다른 단어장은 안 준다');
  assert.deepEqual(JSON.parse(JSON.stringify(await h.부르기('월간순위'))).순위, []);
  assert.deepEqual(JSON.parse(JSON.stringify(await h.부르기('내기록', '김체험'))), []);
  assert.equal((await h.부르기('구독등록', {})).ok, false, '알림은 안 켠다');
  assert.equal((await h.부르기('문장기록저장', {})).ok, false);
  assert.equal(h.부른.length, 1, '서버에는 열기 한 번뿐');
});

test('공용 부르기가 체험부르기_ 를 먼저 묻는다 — 선생님 화면엔 체험부르기_ 가 없다', () => {
  const 공용 = readFileSync(new URL('../services/shared-ui.js', import.meta.url), 'utf8');
  assert.match(공용, /if\(typeof 체험부르기_ === 'function'\)/);
  const 선생님 = readFileSync(new URL('../teacher.html', import.meta.url), 'utf8');
  assert.ok(!선생님.includes('function 체험부르기_'));
});

/* ---------------- 저장소 — 로그인 없는 손님이 「체험 」 단어장을 읽을 때 ---------------- */
async function 저장소판() {
  const store = new TableStore([{ name: '설정', maxRows: 20, maxColumns: 26, cells: {} }]);
  store.getSheetByName('설정').appendRow(['항목', '값']);
  const 목록 = store.insertSheet('단어장목록');
  목록.appendRow(['단어장', '종류', '시트이름', '색', '레슨묶음', '과', '하루몫', '소리']);
  목록.appendRow(['체험 저학년', '', '단어_체험 저학년', '', 10, '', '', '']);
  목록.appendRow(['600-1', '', '단어_600-1', '', 10, '', '', '']);
  for (const [이름, n] of [['단어_체험 저학년', 30], ['단어_600-1', 200]]) {
    const sh = store.insertSheet(이름); sh.appendRow(['번호', '영어', '뜻']);
    for (let i = 1; i <= n; i++) sh.appendRow([i, 'w' + i, '뜻' + i]);
  }
  const 학생 = store.insertSheet('학생'); 학생.appendRow(['반', '이름', '비밀번호']); 학생.appendRow(['', '홍길동', '1111']);
  store.insertSheet('기록').appendRow(['시각', '반', '이름']);
  const db = fakeDb();
  const { documents } = await createDatasetDocuments(store, { digest });
  for (const [p, d] of documents) db.docs.set(`vocabDatasets/t/${p}`, d);
  return db;
}

test('손님(역할 없음)은 「체험 」 단어장을 읽을 수 있고, 그때 체험 단어장 · 단어장목록 · 설정 표만 읽는다', async () => {
  const db = await 저장소판();
  const 읽은 = [];
  const 원래 = db.docs.get.bind(db.docs);
  db.docs.get = k => { 읽은.push(k); return 원래(k); };
  const 손님 = new FirestoreRepository(db, 't', { user: { uid: 'anon-abc', getIdToken: async () => '' } });
  const 단어 = await 손님.call('단어가져오기', ['체험 저학년']);
  assert.equal(단어.length, 30);
  const 표 = 읽은.filter(k => /\/tables\//.test(k));
  assert.ok(표.length > 0);
  assert.ok(!표.some(k => /600-1|%ED%95%99|학생|기록/.test(decodeURIComponent(k))), '다른 표는 안 읽는다: ' + 표.join(', '));
  assert.equal([...db.docs.keys()].filter(k => k.includes('/journal/')).length, 0, '아무것도 안 쓴다');
});

test('신청 페이지(trial.html)는 웹에만 — 앱 번들(FILES)에 안 들어가고, 동의 없이는 못 보낸다', () => {
  const 만들기 = readFileSync(new URL('../scripts/build-app.mjs', import.meta.url), 'utf8');
  assert.ok(!만들기.includes('trial.html'), '앱 안에서 개인정보를 받지 않는다');
  const 쪽 = readFileSync(new URL('../trial.html', import.meta.url), 'utf8');
  assert.match(쪽, /학부모님께서 직접 입력해 주십시오/);
  assert.match(쪽, /<td>체험이 끝나고 30일 뒤<\/td>/);
  assert.match(쪽, /if\(!값\.동의\)/);
  assert.match(쪽, /fn: '신청'/);
  const 방침 = readFileSync(new URL('../privacy.html', import.meta.url), 'utf8');
  assert.match(방침, /3일 무료 체험 신청/);
});

test('로그인 화면 — 「처음이신가요」 자리에 「가입 · 3일 무료 체험」, 바깥 주소(앱에서는 브라우저로)', () => {
  assert.match(html, /id="btnGuide">가입 · 3일 무료 체험<\/button>/);
  assert.ok(!html.includes('처음이신가요'));
  assert.match(html, /\$\('btnGuide'\)\.onclick=function\(\)\{ location\.href='https:\/\/smarthb-english\.github\.io\/Vocab\/trial\.html'; \};/);
  const 설정 = JSON.parse(readFileSync(new URL('../capacitor.config.json', import.meta.url), 'utf8'));
  assert.ok(!(설정.server?.allowNavigation ?? []).some(h => String(h).includes('github.io')), '앱 안에서 열리게 바꾸지 않는다');
});
