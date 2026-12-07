import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { OperationProgressBar } from './components/OperationProgressBar.tsx';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <>
    <OperationProgressBar />
    <App />
  </>
);
