// Hook dùng chung cho mọi nút ghi blockchain (M07-R06): chạy runChainAction và hiện ConfirmTxModal
// theo từng bước. Màn hình chỉ cần:
//   const { startChainAction, chainActionModal, isChainActionRunning } = useChainAction();
//   await startChainAction({ title: 'Nhận nhiệm vụ', action: 'Accept', prepare: async () => ({ ... }) });
//   ... và đặt {chainActionModal} vào JSX.
import { useCallback, useRef, useState } from 'react';
import { useSession } from '../session.jsx';
import { useToast } from '../components/Toast.jsx';
import { ConfirmTxModal } from '../components/ConfirmTxModal.jsx';
import { runChainAction } from './chainAction.js';

/** Tham số hiện trong hộp thoại: tên tham số theo ABI của từng hàm. */
const PARAM_NAMES = {
  createTask: ['formHash', 'classification', 'members', 'submitter', 'deadline'],
  accept: ['taskId'],
  reportCannotDo: ['taskId', 'reasonHash'],
  submit: ['taskId', 'submissionHash'],
  requestRework: ['taskId', 'reasonHash'],
  complete: ['taskId', 'chatDigest'],
  cancel: ['taskId', 'chatDigest'],
};

export function useChainAction() {
  const { user } = useSession();
  const showToast = useToast();
  const [modalState, setModalState] = useState(null);
  // Hàm resolve của lời hỏi "Ký hay Từ chối" đang chờ. Dùng ref vì nút trong hộp thoại cần gọi đúng
  // hàm của lần chạy hiện tại, không phải bản cũ bị giữ lại trong closure của lần render trước.
  const resolveApprovalRef = useRef(null);

  const answerApproval = useCallback(isApproved => {
    resolveApprovalRef.current?.(isApproved);
    resolveApprovalRef.current = null;
    setModalState(current => (current ? { ...current, isAwaitingApproval: false } : current));
  }, []);

  const startChainAction = useCallback(
    async ({ title, action, prepare, successMessage }) => {
      setModalState({
        title,
        currentStep: 'prepare',
        contractCall: null,
        errorMessage: '',
        isDone: false,
        isAwaitingApproval: false,
      });
      try {
        const result = await runChainAction({
          expectedWallet: user.wallet,
          action,
          prepare,
          // Dừng ở bước 2: hộp thoại hiện hàm và tham số, chờ người dùng bấm Ký hoặc Từ chối.
          approveSignature: () =>
            new Promise(resolve => {
              resolveApprovalRef.current = resolve;
              setModalState(current => ({ ...current, isAwaitingApproval: true }));
            }),
          onStep: (step, details) =>
            setModalState(current => ({
              ...current,
              currentStep: step,
              contractCall: details?.method
                ? {
                    functionName: details.method,
                    params: details.args.map((argument, index) => [
                      PARAM_NAMES[details.method]?.[index] ?? `#${index}`,
                      Array.isArray(argument) ? argument.join(', ') : argument,
                    ]),
                  }
                : current.contractCall,
            })),
        });
        setModalState(current => ({ ...current, isDone: true }));
        if (successMessage) showToast(successMessage);
        return result;
      } catch (error) {
        // Từ chối ký: đóng hộp thoại, báo một câu, không đổi gì (M07-R05).
        if (error.code === 'REJECTED') {
          setModalState(null);
          showToast(error.message, 'bad');
        } else {
          setModalState(current => ({ ...current, errorMessage: error.message }));
        }
        return null;
      }
    },
    [user, showToast],
  );

  const chainActionModal = modalState && (
    <ConfirmTxModal
      title={modalState.title}
      currentStep={modalState.currentStep}
      contractCall={modalState.contractCall}
      errorMessage={modalState.errorMessage}
      isDone={modalState.isDone}
      isAwaitingApproval={modalState.isAwaitingApproval}
      onApprove={() => answerApproval(true)}
      onReject={() => answerApproval(false)}
      onClose={() => setModalState(null)}
    />
  );

  return {
    startChainAction,
    chainActionModal,
    isChainActionRunning: Boolean(modalState && !modalState.isDone && !modalState.errorMessage),
  };
}
