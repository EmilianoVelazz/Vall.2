import { useEffect, useState } from 'react';
import { reportJsonRequest } from './reportRequest.js';

/**
 * Encapsula la consulta y refresco periódico de programaciones de correo y
 * estado del servidor SMTP/Resend para ExecutiveReportsHub.
 */
export function useReportMailStatus({
  accountEmail,
  deliveryOpen,
  deliveryChangeVersion,
  onAccountChanged,
  onMailConfigured,
}) {
  const [mailStatus, setMailStatus] = useState(null);
  const [mailStatusLoading, setMailStatusLoading] = useState(false);
  const [mailStatusReload, setMailStatusReload] = useState(0);
  const [scheduleLoading, setScheduleLoading] = useState(false);
  const [scheduleLoadError, setScheduleLoadError] = useState('');
  const [scheduleReload, setScheduleReload] = useState(0);
  const [emailSchedules, setEmailSchedules] = useState([]);

  useEffect(() => {
    setEmailSchedules([]);
    setScheduleLoadError('');
    if (!accountEmail) {
      setScheduleLoading(false);
      return undefined;
    }
    const controller = new AbortController();
    setScheduleLoading(true);
    reportJsonRequest(
      '/api/report-email-schedules',
      { signal: controller.signal },
      { expectedOwner: accountEmail, errorMessage: 'No pudimos consultar tus programaciones.' },
    )
      .then((payload) => {
        if (!Array.isArray(payload.data)) throw Error('La lista de programaciones está incompleta.');
        if (!controller.signal.aborted) setEmailSchedules(payload.data);
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          if (error.code === 'REPORT_ACCOUNT_CHANGED') onAccountChanged?.();
          setScheduleLoadError(error.message);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setScheduleLoading(false);
      });
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountEmail, scheduleReload]);

  useEffect(() => {
    if (!deliveryOpen || !accountEmail) return undefined;
    const controller = new AbortController();
    setMailStatusLoading(true);
    setMailStatus(null);
    reportJsonRequest(
      '/api/report-email/status',
      { signal: controller.signal },
      { expectedOwner: accountEmail, timeoutMs: 10000, errorMessage: 'No pudimos comprobar el servidor de correo.' },
    )
      .then((payload) => {
        if (typeof payload.mail?.configured !== 'boolean') {
          throw Error('El servidor no dispone de la comprobación de correo actualizada.');
        }
        if (controller.signal.aborted) return;
        setMailStatus(payload.mail);
        if (payload.mail.configured) onMailConfigured?.();
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          if (error.code === 'REPORT_ACCOUNT_CHANGED') onAccountChanged?.();
          setMailStatus({ configured: null, message: error.message });
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setMailStatusLoading(false);
      });
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deliveryOpen, accountEmail, mailStatusReload]);

  useEffect(() => {
    if (!deliveryOpen || !accountEmail) return undefined;
    const controller = new AbortController();
    let timer;
    let running = false;
    const refresh = async () => {
      if (running || controller.signal.aborted) return;
      running = true;
      clearTimeout(timer);
      const version = deliveryChangeVersion.current;
      try {
        const [scheduled, mail] = await Promise.all([
          reportJsonRequest(
            '/api/report-email-schedules',
            { signal: controller.signal },
            { expectedOwner: accountEmail, timeoutMs: 10000, errorMessage: 'No pudimos consultar tus programaciones.' },
          ),
          reportJsonRequest(
            '/api/report-email/status',
            { signal: controller.signal },
            { expectedOwner: accountEmail, timeoutMs: 10000, errorMessage: 'No pudimos comprobar el servidor de correo.' },
          ),
        ]);
        if (!controller.signal.aborted && version === deliveryChangeVersion.current) {
          if (Array.isArray(scheduled.data)) {
            setEmailSchedules(scheduled.data);
            setScheduleLoadError('');
          }
          if (typeof mail.mail?.configured === 'boolean') setMailStatus(mail.mail);
        }
      } catch (error) {
        if (!controller.signal.aborted && error.code === 'REPORT_ACCOUNT_CHANGED') onAccountChanged?.();
      } finally {
        running = false;
        if (!controller.signal.aborted) timer = setTimeout(refresh, 30000);
      }
    };
    timer = setTimeout(refresh, 30000);
    window.addEventListener('focus', refresh);
    return () => {
      controller.abort();
      clearTimeout(timer);
      window.removeEventListener('focus', refresh);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deliveryOpen, accountEmail]);

  return {
    mailStatus,
    setMailStatus,
    mailStatusLoading,
    setMailStatusLoading,
    setMailStatusReload,
    scheduleLoading,
    scheduleLoadError,
    setScheduleReload,
    emailSchedules,
    setEmailSchedules,
  };
}
