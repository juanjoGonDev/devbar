import type { SimpleResult } from './simple-result.js';

export interface TerminalSnapshot {
  interactive: boolean;
  live: boolean;
  data: string;
  end: number;
  run: number;
  cols: number;
  rows: number;
}

export interface TerminalChunk {
  id: string;
  data: string;
  end: number;
  run: number;
}

export interface TerminalApi {
  getTerminal(processId: string): Promise<TerminalSnapshot>;
  writeTerminal(processId: string, data: string): Promise<SimpleResult>;
  resizeTerminal(
    processId: string,
    cols: number,
    rows: number,
  ): Promise<SimpleResult>;
  openTerminalLink(url: string): Promise<SimpleResult>;
  onTerminalData(callback: (payload: TerminalChunk) => void): () => void;
}
