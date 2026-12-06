// 3일 무료 체험 — 서버 쪽 셈 (functions/src/trial.mjs). 관리자 SDK 꼴만 흉내 낸 작은 판으로 돌린다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { 체험신청, 체험열기, 체험목록, 체험고치기, 체험지우기, 체험끝, 몇째날, 전화정리, 하루최대 } from '../functions/src/trial.mjs';

function 판() {
  const docs = new Map();
  const 사진 = p => ({ exists: docs.has(p), data: () => (docs.has(p) ? structuredClone(docs.get(p)) : undefined) });
  return {
    docs,
    doc: p => ({ path: p, get: async () => 사진(p), set: async (v, o) => { docs.set(p, o?.merge ? { ...(docs.get(p) ?? {}), ...v } : structuredClone(v)); } }),
    runTransaction: async fn => {
      const 쓸 = [];
      const out = await fn({ get: async r => 사진(r.path), set: (r, v) => 쓸.push(['set', r.path, v]), delete: r => 쓸.push(['del', r.path]) });
      for (const [k, p, v] of 쓸) k === 'set' ? docs.set(p, structuredClone(v)) : docs.delete(p);
      return out;
    },
  };
}
const B = 'vocabDatasets/t';
const 서울 = t => Date.parse(t + '+09:00');
const 값 = (더 = {}) => ({ 이름: '김체험', 학년: '중학생', 전화: '010-1234-5678', 동의: true, ...더 });

test('신청하면 체험 아이디 · 네 자리 비번이 나오고, 학생 표가 아닌 trials 에 한 문서가 생긴다', async () => {
  const db = 판();
  const r = await 체험신청(db, B, 값(), 서울('2026-12-06T15:00:00'));
  assert.equal(r.ok, true);
  assert.match(r.아이디, /^체험\d{4}$/);
  assert.match(r.비번, /^\d{4}$/);
  assert.equal(r.단어장, '체험 중학생');
  const d = db.docs.get(`${B}/trials/${r.아이디}`);
  assert.deepEqual([d.이름, d.학년, d.전화, d.열어본수], ['김체험', '중학생', '01012345678', 0]);
  assert.ok(!JSON.stringify(d).includes(r.비번), '비번은 해시로만');
  assert.equal(db.docs.get(`${B}/trialMeta/index`).줄.length, 1);
  assert.ok(![...db.docs.keys()].some(k => k.includes('/tables/')), '표는 안 건드린다');
});

test('같은 번호는 모양이 달라도 한 번만', async () => {
  const db = 판(), t = 서울('2026-12-06T15:00:00');
  assert.equal((await 체험신청(db, B, 값(), t)).ok, true);
  const 또 = await 체험신청(db, B, 값({ 전화: '01012345678', 이름: '다른이름' }), t + 1000);
  assert.deepEqual([또.ok, 또.이미], [false, true]);
  assert.match(또.메시지, /010-7760-4758/);
});

test('동의 · 이름 · 학년 · 번호가 틀리면 안 받는다', async () => {
  const db = 판(), t = Date.now();
  assert.equal((await 체험신청(db, B, 값({ 동의: false }), t)).ok, false);
  assert.equal((await 체험신청(db, B, 값({ 동의: 'true' }), t)).ok, false, '동의는 참일 때만');
  assert.equal((await 체험신청(db, B, 값({ 이름: '  ' }), t)).ok, false);
  assert.equal((await 체험신청(db, B, 값({ 학년: '대학생' }), t)).ok, false);
  assert.equal((await 체험신청(db, B, 값({ 전화: '02-123-4567' }), t)).ok, false);
  assert.equal(db.docs.size, 0);
  assert.equal(전화정리('010 9999-0000'), '01099990000');
});

test(`하루 ${하루최대}명까지 — 그다음은 마감, 다음 날은 다시 받는다`, async () => {
  const db = 판(), t = 서울('2026-12-06T10:00:00');
  for (let i = 0; i < 하루최대; i++) assert.equal((await 체험신청(db, B, 값({ 전화: '0101111' + String(i).padStart(4, '0') }), t + i)).ok, true);
  const 넘침 = await 체험신청(db, B, 값({ 전화: '01022223333' }), t + 999);
  assert.deepEqual([넘침.ok, 넘침.마감], [false, true]);
  assert.equal((await 체험신청(db, B, 값({ 전화: '01022223333' }), 서울('2026-12-07T09:00:00'))).ok, true);
});

test('사흘째 밤 12시에 끝난다 — 밤늦게 신청해도 그날이 첫날', async () => {
  const 시작 = 서울('2026-12-06T23:30:00');
  assert.equal(체험끝(시작), 서울('2026-12-09T00:00:00'));
  assert.equal(몇째날(시작, 서울('2026-12-06T23:59:00')), 0);
  assert.equal(몇째날(시작, 서울('2026-12-07T00:01:00')), 1);
  assert.equal(몇째날(시작, 서울('2026-12-08T22:00:00')), 2);
});

test('열기 — 맞는 비번이면 단어장 · 하루 몫 · 몇째 날을 주고 열어 본 수를 올린다. 끝났으면 연락처만', async () => {
  const db = 판(), 시작 = 서울('2026-12-06T15:00:00');
  const r = await 체험신청(db, B, 값({ 학년: '저학년' }), 시작);
  assert.equal((await 체험열기(db, B, { 아이디: r.아이디, 비번: '0000' === r.비번 ? '1111' : '0000' }, 시작)).ok, false);
  assert.equal((await 체험열기(db, B, { 아이디: '김체험', 비번: r.비번 }, 시작)).ok, false);
  const 열 = await 체험열기(db, B, { 아이디: r.아이디, 비번: r.비번 }, 서울('2026-12-07T16:00:00'));
  assert.deepEqual([열.ok, 열.단어장, 열.하루몫, 열.단어수, 열.몇째날, 열.학년구분, 열.유형], [true, '체험 저학년', 10, 30, 1, '초등', '뜻 고르기']);
  await 체험열기(db, B, { 아이디: r.아이디, 비번: r.비번 }, 서울('2026-12-08T16:00:00'));
  assert.equal(db.docs.get(`${B}/trials/${r.아이디}`).열어본수, 2);
  const 끝 = await 체험열기(db, B, { 아이디: r.아이디, 비번: r.비번 }, 서울('2026-12-09T00:00:01'));
  assert.deepEqual([끝.ok, 끝.끝남], [false, true]);
  assert.match(끝.메시지, /학원에 문의해 주십시오 010-7760-4758/);
  assert.equal(db.docs.get(`${B}/trials/${r.아이디}`).열어본수, 2, '끝난 뒤에는 안 센다');
});

test('끝나고 30일 지난 체험은 다음 신청 때 지워지고, 그 번호로 다시 받을 수 있다', async () => {
  const db = 판(), t = 서울('2026-10-01T10:00:00');
  const 옛 = await 체험신청(db, B, 값(), t);
  const 뒤 = 서울('2026-11-15T10:00:00');
  assert.equal((await 체험신청(db, B, 값({ 전화: '01055556666' }), 뒤)).ok, true);
  assert.equal(db.docs.has(`${B}/trials/${옛.아이디}`), false);
  assert.equal((await 체험신청(db, B, 값(), 뒤 + 1)).ok, true);
});

test('선생님 목록 — 최근 신청부터, 비번 해시는 안 싣는다', async () => {
  const db = 판();
  await 체험신청(db, B, 값({ 이름: '먼저', 전화: '01000000001' }), 서울('2026-12-05T10:00:00'));
  await 체험신청(db, B, 값({ 이름: '나중', 전화: '01000000002' }), 서울('2026-12-06T10:00:00'));
  const 목 = await 체험목록(db, B, 서울('2026-12-06T12:00:00'));
  assert.deepEqual(목.map(x => x.이름), ['나중', '먼저']);
  assert.equal(목[0].전화, '01000000002');
  assert.ok(!JSON.stringify(목).includes('비번'));
});

test('함수 — 손님용 trial(신청 · 열기)은 따로, 목록은 선생님만 여는 aux 로', () => {
  const src = readFileSync(new URL('../functions/src/index.mjs', import.meta.url), 'utf8');
  assert.match(src, /export const trial = onRequest\(/);
  assert.match(src, /fn === '체험목록'/);
  const aux = src.slice(src.indexOf('export const aux'), src.indexOf('export const aux') + 2000);
  assert.ok(aux.indexOf('teacherOk') < aux.indexOf('체험목록'), '체험목록은 선생님 확인 뒤에');
  for (const f of ['체험고치기', '체험지우기']) assert.ok(aux.indexOf('teacherOk') < aux.indexOf(`'${f}'`), f + ' 도 선생님 확인 뒤에');
});

test('선생님이 고치기 — 학년을 바꾸면 단어장도 바뀌고, 번호를 바꾸면 옛 번호는 풀린다', async () => {
  const db = 판(), t = 서울('2026-12-06T15:00:00');
  const r = await 체험신청(db, B, 값(), t);
  const 답 = await 체험고치기(db, B, r.아이디, { 이름: '김고침', 학년: '고학년', 전화: '010-9999-0000' }, t + 1);
  assert.equal(답.ok, true);
  const d = db.docs.get(`${B}/trials/${r.아이디}`);
  assert.deepEqual([d.이름, d.학년, d.전화, d.단어장], ['김고침', '고학년', '01099990000', '체험 고학년']);
  assert.equal(답.목록[0].이름, '김고침');
  assert.ok(!JSON.stringify(답.목록).includes('비번'));
  assert.equal((await 체험신청(db, B, 값({ 이름: '새사람' }), t + 2)).ok, true, '옛 번호로 다시 신청 가능');
  assert.equal((await 체험신청(db, B, 값({ 전화: '01099990000' }), t + 3)).ok, false, '새 번호는 막힌다');
  const 열기 = await 체험열기(db, B, { 아이디: r.아이디, 비번: r.비번 }, t + 4);
  assert.equal(열기.단어장, '체험 고학년');
});

test('고치기 — 다른 체험이 쓰는 번호로는 못 바꾸고, 틀린 값도 안 받는다', async () => {
  const db = 판(), t = 서울('2026-12-06T15:00:00');
  const 하나 = await 체험신청(db, B, 값({ 전화: '01000000001' }), t);
  await 체험신청(db, B, 값({ 전화: '01000000002' }), t);
  const 겹침 = await 체험고치기(db, B, 하나.아이디, { 이름: '김체험', 학년: '중학생', 전화: '01000000002' }, t);
  assert.equal(겹침.ok, false);
  assert.match(겹침.메시지, /다른 체험/);
  assert.equal((await 체험고치기(db, B, 하나.아이디, { 이름: '', 학년: '중학생', 전화: '01000000001' }, t)).ok, false);
  assert.equal((await 체험고치기(db, B, 하나.아이디, { 이름: '김', 학년: '대학생', 전화: '01000000001' }, t)).ok, false);
  assert.equal((await 체험고치기(db, B, '체험0000', { 이름: '김', 학년: '중학생', 전화: '01000000003' }, t)).ok, false);
});

test('선생님이 지우기 — 문서와 목록 줄이 사라지고, 그 번호로 다시 신청할 수 있다', async () => {
  const db = 판(), t = 서울('2026-12-06T15:00:00');
  const r = await 체험신청(db, B, 값(), t);
  const 답 = await 체험지우기(db, B, r.아이디, t + 1);
  assert.equal(답.ok, true);
  assert.deepEqual(답.목록, []);
  assert.ok(!db.docs.has(`${B}/trials/${r.아이디}`));
  assert.equal(db.docs.get(`${B}/trialMeta/index`).줄.length, 0);
  assert.equal((await 체험열기(db, B, { 아이디: r.아이디, 비번: r.비번 }, t + 2)).ok, false);
  assert.equal((await 체험신청(db, B, 값(), t + 3)).ok, true);
  assert.equal((await 체험지우기(db, B, '아무거나', t)).ok, false);
});
