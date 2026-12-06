// 3일 무료 체험 — 학원 밖 웹페이지(trial.html)에서 학부모가 신청한다. 체험생은 학생 표에 섞이지 않는다.
// 저장은 vocabDatasets/{ds}/trials/{아이디} (한 사람 한 문서) 와 trialMeta/index (목록 · 날마다 신청 수) 둘뿐 — 규칙상 손님은 못 읽는다(관리자 SDK 만).
// 막는 장치: 같은 번호는 한 번, 하루 20명, 끝나고 30일 지난 것은 다음 신청 때 지운다 (따로 도는 시계 없음).
import { createHash, randomInt } from 'node:crypto';

export const 체험학년 = {
  저학년: { 단어장: '체험 저학년', 하루몫: 10, 단어수: 30, 학년구분: '초등', 유형: '뜻 고르기' },
  고학년: { 단어장: '체험 고학년', 하루몫: 10, 단어수: 30, 학년구분: '초등', 유형: '뜻 고르기' },
  중학생: { 단어장: '체험 중학생', 하루몫: 20, 단어수: 60, 학년구분: '중등', 유형: '스펠링' },
  고등학생: { 단어장: '체험 고등학생', 하루몫: 20, 단어수: 60, 학년구분: '고등', 유형: '스펠링' },
};
export const 체험일수 = 3, 하루최대 = 20, 남겨둘일수 = 30;
export const 학원연락처 = '010-7760-4758';
const 하루 = 864e5;

export const 서울날 = t => new Date(Number(t) + 9 * 3600e3).toISOString().slice(0, 10);
const 서울자정 = t => Date.parse(서울날(t) + 'T00:00:00+09:00');
/** 신청한 날(서울)을 첫날로 세어 사흘째 밤 12시에 끝난다 */
export const 체험끝 = 시작 => 서울자정(시작) + 체험일수 * 하루;
/** 첫날 0 · 둘째 날 1 · 셋째 날 2 */
export const 몇째날 = (시작, 지금) => Math.round((서울자정(지금) - 서울자정(시작)) / 하루);
export function 전화정리(v) {
  const d = String(v ?? '').replace(/\D/g, '');
  return /^01[016789]\d{7,8}$/.test(d) ? d : '';
}
const 해시 = t => createHash('sha256').update(String(t)).digest('hex');
const 끝난말 = () => '체험이 끝났습니다. 계속하시려면 학원에 문의해 주십시오 ' + 학원연락처;

export async function 체험신청(db, base, 값, 지금 = Date.now()) {
  const 이름 = String(값?.이름 ?? '').trim(), 학년 = String(값?.학년 ?? ''), 전화 = 전화정리(값?.전화);
  if (값?.동의 !== true) return { ok: false, 메시지: '개인정보 수집 · 이용에 동의해 주셔야 체험을 시작하실 수 있습니다.' };
  if (!이름 || 이름.length > 20) return { ok: false, 메시지: '아이 이름을 입력해 주십시오.' };
  if (!Object.hasOwn(체험학년, 학년)) return { ok: false, 메시지: '학년을 선택해 주십시오.' };
  if (!전화) return { ok: false, 메시지: '학부모님 휴대전화 번호를 확인해 주십시오.' };
  const 폰 = 해시('체험|' + 전화);
  const 목록Ref = db.doc(`${base}/trialMeta/index`);
  return db.runTransaction(async t => {
    const 목록 = (await t.get(목록Ref)).data() ?? {};
    const 버릴때 = 지금 - 남겨둘일수 * 하루;
    const 남길 = [], 버릴 = [];
    for (const x of 목록.줄 ?? []) (x.끝날때 < 버릴때 ? 버릴 : 남길).push(x);
    if (남길.some(x => x.폰 === 폰)) return { ok: false, 이미: true, 메시지: '이 번호로는 이미 체험하셨습니다. 계속하시려면 학원에 문의해 주십시오 ' + 학원연락처 };
    const 오늘 = 서울날(지금), 날 = {};
    for (const [d, n] of Object.entries(목록.날 ?? {})) if (d >= 서울날(버릴때)) 날[d] = n;
    if ((날[오늘] ?? 0) >= 하루최대) return { ok: false, 마감: true, 메시지: '오늘 체험 신청이 마감되었습니다. 내일 다시 신청해 주십시오.' };
    const 쓰는 = new Set(남길.map(x => x.아이디));
    let 아이디 = '';
    for (let i = 0; i < 60 && !아이디; i++) { const c = '체험' + randomInt(1000, 10000); if (!쓰는.has(c)) 아이디 = c; }
    if (!아이디) return { ok: false, 메시지: '잠시 후 다시 신청해 주십시오.' };
    const 비번 = String(randomInt(1000, 10000)), 끝날때 = 체험끝(지금), 정보 = 체험학년[학년];
    t.set(db.doc(`${base}/trials/${아이디}`), { 아이디, 이름, 학년, 전화, 비번해시: 해시(아이디 + '|' + 비번),
      만든때: 지금, 끝날때, 열어본수: 0, 마지막: 0, 단어장: 정보.단어장 });
    for (const x of 버릴) t.delete(db.doc(`${base}/trials/${x.아이디}`));
    날[오늘] = (날[오늘] ?? 0) + 1;
    t.set(목록Ref, { 줄: [...남길, { 아이디, 폰, 끝날때 }], 날 });
    return { ok: true, 아이디, 비번, 이름, 끝날때, 단어장: 정보.단어장 };
  });
}

/** 앱에서 체험 아이디로 들어올 때. 열어 본 횟수를 하나 올린다. 끝났으면 학원 연락처만 */
export async function 체험열기(db, base, 값, 지금 = Date.now()) {
  const 아이디 = String(값?.아이디 ?? '').trim(), 비번 = String(값?.비번 ?? '').trim();
  if (!/^체험\d{4}$/.test(아이디)) return { ok: false, 메시지: '체험 아이디를 확인해 주십시오.' };
  const ref = db.doc(`${base}/trials/${아이디}`);
  const d = (await ref.get()).data();
  if (!d || d.비번해시 !== 해시(아이디 + '|' + 비번)) return { ok: false, 메시지: '아이디나 비밀번호가 다릅니다.' };
  if (지금 >= d.끝날때) return { ok: false, 끝남: true, 이름: d.이름, 메시지: 끝난말() };
  await ref.set({ 열어본수: (Number(d.열어본수) || 0) + 1, 마지막: 지금 }, { merge: true });
  const 정보 = 체험학년[d.학년] ?? 체험학년.저학년;
  return { ok: true, 아이디, 이름: d.이름, 학년: d.학년, 학년구분: 정보.학년구분, 단어장: 정보.단어장, 하루몫: 정보.하루몫,
    단어수: 정보.단어수, 유형: 정보.유형, 시작: d.만든때, 끝날때: d.끝날때, 몇째날: 몇째날(d.만든때, 지금), 지금, 연락처: 학원연락처 };
}

/** 선생님 화면 — 체험 신청 목록 (최근 신청부터). 비번은 안 싣는다 */
export async function 체험목록(db, base, 지금 = Date.now()) {
  const 목록 = (await db.doc(`${base}/trialMeta/index`).get()).data() ?? {};
  const 줄 = await Promise.all((목록.줄 ?? []).map(x => db.doc(`${base}/trials/${x.아이디}`).get().then(s => s.data())));
  return 줄.filter(Boolean).map(d => ({ 아이디: d.아이디, 이름: d.이름, 학년: d.학년, 전화: d.전화, 만든때: d.만든때,
    끝날때: d.끝날때, 끝남: 지금 >= d.끝날때, 열어본수: Number(d.열어본수) || 0, 마지막: Number(d.마지막) || 0 }))
    .sort((a, b) => b.만든때 - a.만든때);
}

/** 선생님 화면 — 이름 · 학년 · 번호 고치기. 학년이 바뀌면 체험 단어장도 바뀐다. 번호는 다른 체험과 겹치면 안 받는다. 고친 뒤 목록을 돌려준다 */
export async function 체험고치기(db, base, 아이디, 값, 지금 = Date.now()) {
  const 이름 = String(값?.이름 ?? '').trim(), 학년 = String(값?.학년 ?? ''), 전화 = 전화정리(값?.전화);
  if (!이름 || 이름.length > 20) return { ok: false, 메시지: '이름을 입력해 주십시오.' };
  if (!Object.hasOwn(체험학년, 학년)) return { ok: false, 메시지: '학년을 선택해 주십시오.' };
  if (!전화) return { ok: false, 메시지: '휴대전화 번호를 확인해 주십시오.' };
  const 목록Ref = db.doc(`${base}/trialMeta/index`), ref = db.doc(`${base}/trials/${String(아이디 ?? '')}`);
  const r = await db.runTransaction(async t => {
    const 목록 = (await t.get(목록Ref)).data() ?? {}, d = (await t.get(ref)).data();
    if (!d) return { ok: false, 메시지: '이미 지워진 체험입니다.' };
    const 폰 = 해시('체험|' + 전화), 줄 = 목록.줄 ?? [];
    if (줄.some(x => x.폰 === 폰 && x.아이디 !== d.아이디)) return { ok: false, 메시지: '이 번호로 신청한 다른 체험이 있습니다.' };
    t.set(ref, { ...d, 이름, 학년, 전화, 단어장: 체험학년[학년].단어장 });
    t.set(목록Ref, { ...목록, 줄: 줄.map(x => (x.아이디 === d.아이디 ? { ...x, 폰 } : x)) });
    return { ok: true };
  });
  return r.ok ? { ok: true, 목록: await 체험목록(db, base, 지금) } : r;
}

/** 선생님 화면 — 지우기. 목록에서도 빠지니 그 번호로 다시 신청할 수 있다. 지운 뒤 목록을 돌려준다 */
export async function 체험지우기(db, base, 아이디, 지금 = Date.now()) {
  const 목록Ref = db.doc(`${base}/trialMeta/index`), id = String(아이디 ?? '');
  if (!/^체험\d{4}$/.test(id)) return { ok: false, 메시지: '체험 아이디가 맞지 않습니다.' };
  await db.runTransaction(async t => {
    const 목록 = (await t.get(목록Ref)).data() ?? {};
    t.delete(db.doc(`${base}/trials/${id}`));
    t.set(목록Ref, { ...목록, 줄: (목록.줄 ?? []).filter(x => x.아이디 !== id) });
  });
  return { ok: true, 목록: await 체험목록(db, base, 지금) };
}
