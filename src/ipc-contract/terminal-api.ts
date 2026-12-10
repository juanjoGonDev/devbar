import type { SimpleResult } from './simple-result.js';

export interface TerminalSnapshot {
  interactive: boolean;
  live: boolean;
  data: string;
  end: number;
  cols: number;
  rows: number;
}

export interface TerminalChunk {
  id: string;
  data: string;
  end: number;
}

export interface TerminalApi {
  getTerminal(processId: string): Promise<TerminalSnapshot>;
  writeTerminal(processId: string, data: string): Promise<SimpleResult>;
  resizeTerminal(
    processId: string,
    cols: number,
    rows: number,
  ): Promise<SimpleResult>;
  onTerminalData(callback: (payload: TerminalChunk) => void): () => void;
}
