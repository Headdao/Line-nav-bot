const API = 'https://api.line.me/v2/bot';

export interface LineClient {
  push(to: string, texts: string[]): Promise<void>;
  reply(replyToken: string, texts: string[]): Promise<void>;
  /** 本月已用的推播則數 */
  quotaConsumption(): Promise<number>;
  /** 本月推播上限；無上限時回傳 undefined */
  quota(): Promise<number | undefined>;
}

export function lineClient(token: string): LineClient {
  const call = async (path: string, init: RequestInit = {}) => {
    const res = await fetch(`${API}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...init.headers },
    });
    if (!res.ok) throw new Error(`LINE ${path} ${res.status}: ${await res.text()}`);
    return res.json() as Promise<any>;
  };
  const messages = (texts: string[]) => texts.slice(0, 5).map((text) => ({ type: 'text', text }));
  return {
    push: (to, texts) => call('/message/push', { method: 'POST', body: JSON.stringify({ to, messages: messages(texts) }) }),
    reply: (replyToken, texts) =>
      call('/message/reply', { method: 'POST', body: JSON.stringify({ replyToken, messages: messages(texts) }) }),
    quotaConsumption: async () => (await call('/message/quota/consumption')).totalUsage as number,
    quota: async () => {
      const q = await call('/message/quota');
      return q.type === 'limited' ? (q.value as number) : undefined;
    },
  };
}
