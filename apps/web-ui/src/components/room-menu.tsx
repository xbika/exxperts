// A ⋯ menu: the room's in its top bar, and a task's in its row.
import { useEffect, useRef, useState } from "react";
import { ROOM_MENU_LABEL } from "../new-room-from-room-copy";
import { MoreIcon } from "./icons";
import { useEscapeKey } from "./use-escape-key";

export interface RoomMenuItem { label: string; title?: string; danger?: boolean; disabled?: boolean; /** Stands under a line, apart from the others. */ apart?: boolean; onPick: () => void }

/** `fixed`: the menu floats over the page at its button, so a scrolling list it sits in (the sidebar's) never cuts it off.
 *  `tabIndex`: -1 keeps the button out of the Tab order, as a sidebar row's buttons are. */
export function RoomMenu({ items, label = ROOM_MENU_LABEL, fixed = false, tabIndex }: { items: RoomMenuItem[]; label?: string; fixed?: boolean; tabIndex?: number }) {
	const [open, setOpen] = useState(false);
	const [at, setAt] = useState<{ top: number; left: number } | null>(null);
	const holderRef = useRef<HTMLSpanElement | null>(null);
	const buttonRef = useRef<HTMLButtonElement | null>(null);
	const firstItemRef = useRef<HTMLButtonElement | null>(null);
	useEscapeKey(() => {
		setOpen(false);
		buttonRef.current?.focus();
	}, open);

	useEffect(() => {
		if (!open) return;
		firstItemRef.current?.focus();
		const closeOutside = (event: PointerEvent) => {
			if (!(event.target instanceof Node) || !holderRef.current?.contains(event.target)) setOpen(false);
		};
		document.addEventListener("pointerdown", closeOutside);
		return () => document.removeEventListener("pointerdown", closeOutside);
	}, [open]);

	if (items.length === 0) return null;
	return (
		<span className="room-menu-holder" ref={holderRef}>
			<button ref={buttonRef} type="button" className="rs-btn rs-btn-icon rs-btn-sm room-menu-button" aria-label={label} title={label} aria-haspopup="menu" aria-expanded={open} tabIndex={tabIndex} onClick={() => {
				const box = buttonRef.current?.getBoundingClientRect();
				if (fixed && box) setAt({ top: box.bottom + 4, left: box.left });
				setOpen((now) => !now);
			}}>
				<MoreIcon size={18} />
			</button>
			{open && (
				<div className={`room-menu${fixed ? " is-fixed" : ""}`} role="menu" aria-label={label} style={fixed && at ? { top: at.top, left: at.left } : undefined}>
					{items.map((item, index) => (
						<button
							key={item.label}
							{...(index === 0 ? { ref: firstItemRef } : {})}
							type="button"
							role="menuitem"
							title={item.title}
							disabled={item.disabled}
							className={[item.danger && "room-menu-danger", item.apart && "room-menu-apart"].filter(Boolean).join(" ") || undefined}
							onClick={() => {
								setOpen(false);
								// The ⋯ button holds focus as a dialog opens, so the dialog gives it back on close: this item goes.
								buttonRef.current?.focus();
								item.onPick();
							}}
						>
							{item.label}
						</button>
					))}
				</div>
			)}
		</span>
	);
}
