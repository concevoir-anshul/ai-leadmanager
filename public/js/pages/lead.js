import { h, mount, api, leadName } from '../core.js';
import { renderConversation } from '../conversation.js';

export default async function leadPage(ctx, id) {
  ctx.flush();
  const { lead } = await api.get(`/api/leads/${id}`);
  ctx.setTitle(leadName(lead));
  ctx.setActions(h('a', { class: 'btn', href: '#/leads' }, '← All leads'));
  const thread = h('div', { class: 'thread' });
  const side = h('aside', { class: 'side-panel' });
  mount(ctx.content, h('div', { class: 'convo' }, thread, side));
  return renderConversation(id, thread, side);
}
