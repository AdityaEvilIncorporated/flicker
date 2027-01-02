import { useServer } from '@flicker/dock-sdk/ui';
import { PATH, type Chat } from './model';

/** Beside "Replies on WhatsApp" on the home screen. */
export default function ChatsNow() {
  const { data } = useServer<{ chats: Chat[] }>(`${PATH}/chats`, { live: true });
  const unseen = data?.chats.reduce((sum, one) => sum + one.unseen, 0) ?? 0;
  return unseen === 0 ? null : <>{unseen} new</>;
}
