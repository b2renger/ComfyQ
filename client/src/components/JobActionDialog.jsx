import React from 'react';
import ConfirmDialog from './ui/ConfirmDialog';
import { useSocket } from '../context/SocketContext';

// The question before a job is cancelled or deleted, on every page that offers it.
// `action` comes from jobAction() (utils/jobDisplay.js); null closes the window.
const JobActionDialog = ({ action, onClose }) => {
    const { cancelJob, deleteJob } = useSocket();
    const others = !!action && !action.isMine;
    return (
        <ConfirmDialog
            isOpen={!!action}
            title={action?.title || ''}
            message={action?.message || ''}
            confirmLabel={action?.kind === 'cancel' ? 'Yes, cancel job' : 'Yes, delete'}
            requirePassword={others}
            passwordHint={others
                ? `${action.userId}'s job — admin password required. If no password is set, this action is disabled.`
                : null}
            onClose={onClose}
            onConfirm={(pw) => {
                if (!action) return;
                if (action.kind === 'cancel') cancelJob(action.jobId, pw);
                else deleteJob(action.jobId, pw);
                onClose();
            }}
        />
    );
};

export default JobActionDialog;
