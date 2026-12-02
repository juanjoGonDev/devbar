import type { ProcessStatus } from '../domain-types.js';

/** One row of the logs window's sidebar: a service, action, script or run. */
export interface LogListItem {
  id: string;
  type: 'command' | 'action' | 'prescript' | 'pipeline';
  name: string;
  icon: string | null;
  iconColor: string | null;
  lineCount: number;
  status: ProcessStatus;
  warnCount: number;
  errorCount: number;
  startedAt: number | null;
  lastFinishedAt: number | null;
  /** Why its last run or stop failed: with `stopping`, a stop gave up. */
  lastError: string | null;
  /** What main actually retains for this item, frozen at start. */
  logLimit: number;
}
export interface LogListGroup {
  groupId: string;
  groupName: string;
  groupIcon: string;
  groupIconColor: string | null;
  items: LogListItem[];
}
