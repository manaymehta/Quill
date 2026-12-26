import React from 'react';
import { createPortal } from 'react-dom';
import { useModalStore } from './useModalStore';
import { useModalPresence } from './useModalPresence';

const ConfirmModal = () => {
    const confirmModal = useModalStore((s) => s.confirmModal);
    const closeConfirmModal = useModalStore((s) => s.closeConfirmModal);
    const { isOpen, title, message, confirmLabel, onConfirm } = confirmModal;
    const { mounted, closing } = useModalPresence(isOpen);

    if (typeof window === 'undefined' || !document.body || !mounted) return null;

    const handleConfirmClick = () => {
        if (onConfirm) onConfirm();
        closeConfirmModal();
    };

    // Every confirm button is the app's coral: it's the dialog's main action, whatever the variant
    const confirmBtnStyles = 'bg-[#e85d56] text-white hover:bg-[#fb6d65] shadow-lg shadow-[#e85d56]/20';

    return createPortal(
        <div
            data-closing={closing ? 'true' : undefined}
            className="modal-overlay fixed inset-0 z-[999] flex items-center justify-center p-4 bg-stone-900/40 backdrop-blur-[2px]"
            // Taps here don't count as "outside" for the dock list (TabDock): closing an unsaved
            // note from the list asks here first, and the list stays open through it
            data-confirm-modal
            onPointerDown={(e) => e.stopPropagation()}
            onTouchStart={(e) => e.stopPropagation()}
            onClick={(e) => {
                e.stopPropagation();
                e.preventDefault();
                closeConfirmModal();
            }}
        >
            <div
                className="modal-card w-full max-w-[320px] bg-(--page-bg) rounded-2xl shadow-2xl border border-[#3c4043] overflow-hidden flex flex-col p-5 text-white relative"
                onClick={e => e.stopPropagation()}
            >
                <div className="mb-2">
                    <h2 className="text-lg font-bold text-stone-100 tracking-tight pr-6">
                        {title}
                    </h2>
                </div>

                <div className="flex flex-col gap-3 mt-1">
                    <p className="text-stone-300 text-sm leading-relaxed">
                        {message}
                    </p>

                    <div className="pt-2 flex w-full space-x-3">
                        <button
                            onClick={closeConfirmModal}
                            className="flex-1 py-2.5 bg-[#2d2e30] text-gray-300 text-sm font-medium rounded-xl hover:bg-[#3c4043] transition-colors"
                        >
                            Cancel
                        </button>
                        <button
                            onClick={handleConfirmClick}
                            className={`flex-1 py-2.5 text-sm font-medium rounded-xl transition-colors ${confirmBtnStyles}`}
                        >
                            {confirmLabel}
                        </button>
                    </div>
                </div>
            </div>
        </div>,
        document.body
    );
};

export default ConfirmModal;
