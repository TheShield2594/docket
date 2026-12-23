import { TASK_STATUS_LABEL, type TaskStatus } from "@platform/team/model";

export const TaskMark = ({ status }: { status: TaskStatus }) => (
  <span className={`mark mark--${status}`} title={TASK_STATUS_LABEL[status]}>
    <span className="sr-only">{TASK_STATUS_LABEL[status]}</span>
  </span>
);
