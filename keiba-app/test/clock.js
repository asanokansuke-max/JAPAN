// テストの「今」を固定する（偽ページの開催日 2026-12-20 の前の週に合わせる）。
// 時間は進むので、処理時間の計測などはそのまま動く。
export const FIXED_NOW = Date.parse('2026-12-18T12:00:00+09:00');
const RealDate = Date;
const shift = FIXED_NOW - RealDate.now();
export class FakeDate extends RealDate {
  constructor(...args) { if (args.length) super(...args); else super(RealDate.now() + shift); }
  static now() { return RealDate.now() + shift; }
}
globalThis.Date = FakeDate;
