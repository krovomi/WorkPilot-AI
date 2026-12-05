import { useTrackerLinkRequestStore } from "../../stores/tracker-link-request-store";
import { useTaskStore } from "../../stores/task-store";
import { TrackerLinkDialog } from "./TrackerLinkDialog";

/** The link dialog of the card a menu asked for, mounted once by the board (BoardDialogs). */
export function TrackerLinkRequestDialog() {
	const taskId = useTrackerLinkRequestStore((s) => s.taskId);
	const tracker = useTrackerLinkRequestStore((s) => s.tracker);
	const close = useTrackerLinkRequestStore((s) => s.close);
	const task = useTaskStore((s) => (taskId ? s.tasks.find((item) => item.id === taskId) : undefined));
	if (!task) return null;
	return (
		<TrackerLinkDialog
			key={task.id}
			task={task}
			open
			tracker={tracker}
			onOpenChange={close}
		/>
	);
}
