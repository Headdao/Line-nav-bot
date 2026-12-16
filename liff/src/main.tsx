import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { httpApi } from './lib/api';
import { initLiff } from './lib/liff';
import { MOCK_HITS, mockApi } from './lib/mock';
import { liffPlatform, mockPlatform } from './lib/platform';
import './styles.css';

const root = createRoot(document.getElementById('root')!);

initLiff().then(
  (session) => {
    const api = session.mock ? mockApi(undefined, { hits: MOCK_HITS }) : httpApi(session.getIdToken);
    root.render(
      <StrictMode>
        <App api={api} platform={session.mock ? mockPlatform() : liffPlatform} />
      </StrictMode>,
    );
  },
  (e: Error) => {
    root.render(
      <div className="page">
        <div className="center">
          <h1>打不開</h1>
          <p style={{ margin: 0 }}>請從 LINE 的選單重新開啟。</p>
          <p style={{ margin: 0, fontSize: 13 }}>{e.message}</p>
        </div>
      </div>,
    );
  },
);
