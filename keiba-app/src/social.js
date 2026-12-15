// リアクション（予想・コメントに 👍🔥😂😱🙏）。サーバー・GAS・プレビューで共用
export const REACTIONS = ['👍', '🔥', '😂', '😱', '🙏'];

/** obj.reactions = { '👍': [userId, ...] } を、押した人で付けたり外したり */
export function toggleReaction(obj, emoji, userId) {
  if (!REACTIONS.includes(emoji)) throw new Error('そのリアクションは使えません');
  const r = { ...(obj.reactions || {}) };
  const list = new Set(r[emoji] || []);
  if (list.has(userId)) list.delete(userId); else list.add(userId);
  if (list.size) r[emoji] = [...list]; else delete r[emoji];
  obj.reactions = r;
  return r;
}

/** 画面用: [{ e, n, mine, who: ['たろう', ...] }] */
export function reactionView(reactions, users, meId) {
  return REACTIONS.filter((e) => reactions?.[e]?.length).map((e) => ({
    e, n: reactions[e].length, mine: reactions[e].includes(meId),
    who: reactions[e].map((id) => users[id]?.name).filter(Boolean),
  }));
}
