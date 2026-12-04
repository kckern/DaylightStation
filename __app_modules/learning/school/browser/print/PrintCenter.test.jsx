import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import PrintCenter from "./PrintCenter.jsx";

const printablesMock = vi.fn();
const quotaMock = vi.fn();
const requestPrintMock = vi.fn();
const pendingMock = vi.fn();
const approveMock = vi.fn();
const denyMock = vi.fn();
const requestsMock = vi.fn();
vi.mock("../schoolApi.js", () => ({
  schoolApi: {
    printables: (...a) => printablesMock(...a),
    printablePreviewUrl: id => `/api/v1/school/print/printables/${encodeURIComponent(id)}/preview`,
    printQuota: (...a) => quotaMock(...a),
    requestPrint: (...a) => requestPrintMock(...a),
    printPending: (...a) => pendingMock(...a),
    approvePrint: (...a) => approveMock(...a),
    denyPrint: (...a) => denyMock(...a),
    printRequests: (...a) => requestsMock(...a),
  },
}));

let profile;
vi.mock("../identity/SchoolProfileContext.jsx", () => ({
  useSchoolProfile: () => profile,
}));

beforeEach(() => {
  profile = {
    currentUser: { id: 'learner2', name: 'learner2', birthyear: 2016 },
    roster: [{ id: 'learner2', name: 'learner2', birthyear: 2016 }, { id: 'dad', name: 'Papa', birthyear: 1984 }],
    openPicker: vi.fn(),
  };
  printablesMock.mockReset().mockResolvedValue({ ok: true, status: 200, data: [{ id: 'caps', label: 'State Capitals', type: 'bank', pages: 2 }] });
  quotaMock.mockReset().mockResolvedValue({ ok: true, status: 200, data: { pagesInWindow: 1, remaining: 4, pagesPerWindow: 5, windowMinutes: 60 } });
  requestPrintMock.mockReset();
  pendingMock.mockReset().mockResolvedValue({ ok: true, status: 200, data: [] });
  approveMock.mockReset().mockResolvedValue({ ok: true, status: 200, data: { decision: 'printed' } });
  denyMock.mockReset().mockResolvedValue({ ok: true, status: 200, data: { decision: 'denied' } });
  requestsMock.mockReset().mockResolvedValue({ ok: true, status: 200, data: [] });
});

describe('PrintCenter', () => {
  it('shows the quota banner and the printables', async () => {
    render(<PrintCenter />);
    expect(await screen.findByText('State Capitals')).toBeInTheDocument();
    expect(screen.getByText('4 of 5')).toBeInTheDocument();
    expect(screen.getByText('2 pages')).toBeInTheDocument();
  });

  it('keeps catalogue retry focused until worksheets are available', async () => {
    let finish;
    printablesMock.mockResolvedValueOnce({ ok: false, status: 503 })
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    render(<PrintCenter />);
    const retry = await screen.findByRole('button', { name: 'Try again' });
    retry.focus();
    fireEvent.click(retry);
    expect(retry).toHaveFocus();
    expect(retry).toHaveAccessibleName('Loading…');
    expect(retry).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(retry);
    expect(printablesMock).toHaveBeenCalledTimes(2);
    await act(async () => finish({ ok: true, data: [{ id: 'caps', label: 'State Capitals' }] }));
    expect(screen.getByRole('heading', { name: 'Worksheets' })).toHaveFocus();
  });

  it('a print under quota shows the printing confirmation', async () => {
    let finish;
    requestPrintMock.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    render(<PrintCenter />);
    const button = await screen.findByRole('button', { name: 'Print State Capitals' });
    button.focus();
    fireEvent.click(button);
    expect(button).toHaveFocus();
    expect(button).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(button);
    expect(requestPrintMock).toHaveBeenCalledTimes(1);
    const worksheet = screen.getByRole('heading', { name: 'State Capitals' }).closest('li');
    await act(async () => finish({ ok: true, status: 200, data: { decision: 'printed', pages: 2, remaining: 2 } }));
    const status = within(worksheet).getByRole('status');
    expect(status).toHaveTextContent(/check the kitchen printer/i);
    expect(status).toHaveFocus();
    expect(within(worksheet).getByRole('button', { name: 'Print another copy State Capitals' })).toBeEnabled();
    expect(requestPrintMock).toHaveBeenCalledWith({ userId: 'learner2', printableId: 'caps', copies: 1 });
  });

  it('gives a signed-in learner a separate read-only PDF preview', async () => {
    render(<PrintCenter />);
    expect(await screen.findByRole('link', { name: /preview state capitals pdf/i })).toHaveAttribute(
      'href', '/api/v1/school/print/printables/caps/preview',
    );
    expect(screen.getByRole('button', { name: 'Print State Capitals' })).toBeEnabled();
    expect(requestPrintMock).not.toHaveBeenCalled();
  });

  it('withholds preview and print while a worksheet is unavailable, then restores them after a fresh check', async () => {
    const worksheet = { id: 'caps', label: 'State Capitals', type: 'bank' };
    printablesMock.mockResolvedValueOnce({ ok: true, data: [{ ...worksheet, pages: null, available: false }] });
    render(<PrintCenter />);
    expect(await screen.findByText('Unavailable to print')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /preview state capitals/i })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Print State Capitals' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect(await screen.findByRole('link', { name: /preview state capitals/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Print State Capitals' })).toBeEnabled();
  });

  it('keeps a pending request visible even if the quota now allows the worksheet', async () => {
    requestsMock.mockResolvedValue({ ok: true, status: 200, data: [
      { id: 'pr_1', status: 'pending', printableId: 'caps', label: 'State Capitals' },
    ] });
    render(<PrintCenter />);
    expect(await screen.findByText('Waiting for approval')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Print State Capitals' })).toBeNull();
  });

  it('shows an older pending request before completed requests in the collapsed list', async () => {
    requestsMock.mockResolvedValue({ ok: true, status: 200, data: [
      { id: 'newest', status: 'sent', printableId: 'newest', label: 'Newest worksheet' },
      { id: 'recent', status: 'denied', printableId: 'recent', label: 'Recent worksheet' },
      { id: 'pending', status: 'pending', printableId: 'caps', label: 'State Capitals' },
    ] });
    render(<PrintCenter />);
    const history = await screen.findByTestId('my-print-asks');
    const rows = within(history).getAllByRole('listitem');
    expect(rows[0]).toHaveTextContent('State Capitals');
    expect(rows[0]).toHaveTextContent('Waiting for a grown-up');
    expect(rows[1]).toHaveTextContent('Newest worksheet');
  });

  it('keeps a newly resolved request visible after refreshing the collapsed history', async () => {
    const otherRequests = [
      { id: 'a', status: 'sent', label: 'Recent worksheet', at: '2026-12-03T12:00:00Z' },
      { id: 'b', status: 'sent', label: 'Another worksheet', at: '2026-12-03T11:00:00Z' },
    ];
    const olderRequest = { id: 'previously-pending', printableId: 'caps', label: 'State Capitals', at: '2026-12-02T12:00:00Z' };
    requestsMock
      .mockResolvedValueOnce({ ok: true, data: [...otherRequests, { ...olderRequest, status: 'pending' }] })
      .mockResolvedValue({ ok: true, data: [
        ...otherRequests, { ...olderRequest, status: 'denied', deniedAt: '2026-12-03T13:00:00Z' },
      ] });
    render(<PrintCenter />);
    const history = await screen.findByTestId('my-print-asks');
    fireEvent.click(within(history).getByRole('button', { name: 'Refresh requests' }));
    const changedStatus = await within(history).findByText('Request declined');
    expect(changedStatus.closest('li')).toHaveTextContent('State Capitals');
    expect(within(history).getByRole('status')).toHaveTextContent('State Capitals: Request declined.');
  });

  it('keeps a just-filed request visible when its refresh fails', async () => {
    quotaMock.mockResolvedValue({ ok: true, data: { remaining: 1, pagesPerWindow: 5 } });
    requestsMock.mockResolvedValueOnce({ ok: true, data: [] }).mockResolvedValue({ ok: false, status: 503 });
    requestPrintMock.mockResolvedValue({ ok: true, data: { decision: 'approval', requestId: 'pr_1' } });
    render(<PrintCenter />);
    fireEvent.click(await screen.findByRole('button', { name: 'Ask to print State Capitals' }));

    expect(await screen.findByText('Waiting for approval')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Refresh requests' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Ask to print State Capitals' })).toBeNull();
  });

  it('removes an approved request even if the following refresh still contains it', async () => {
    profile.currentUser = { id: 'dad', name: 'Papa', birthyear: 1984 };
    pendingMock.mockResolvedValue({ ok: true, data: [
      { id: 'pr_1', userId: 'learner2', printableId: 'caps', label: 'State Capitals', pages: 2 },
    ] });
    let finish;
    approveMock.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    render(<PrintCenter />);
    const approve = await screen.findByRole('button', { name: 'Approve and print' });
    approve.focus();
    fireEvent.click(approve);
    expect(approve).toHaveFocus();
    expect(approve).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('button', { name: 'Deny' })).toBeDisabled();
    fireEvent.click(approve);
    expect(approveMock).toHaveBeenCalledTimes(1);
    await act(async () => finish({ ok: false, status: 503 }));
    expect(approve).toHaveFocus();
    expect(approve).toHaveAccessibleName('Approve and print');
    fireEvent.click(approve);
    await waitFor(() => expect(pendingMock).toHaveBeenCalledTimes(2));
    expect(screen.getByText('Sent to printer').parentElement).toHaveFocus();
    expect(screen.queryByRole('button', { name: 'Approve and print' })).toBeNull();
  });

  it('gives guests one sign-in action for the catalogue', async () => {
    profile.currentUser = null;
    render(<PrintCenter />);
    await screen.findByText('State Capitals');
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(profile.openPicker).toHaveBeenCalledOnce();
    expect(requestPrintMock).not.toHaveBeenCalled();
  });

  it('an over-quota print shows the "asked a grown-up" message', async () => {
    quotaMock.mockResolvedValue({ ok: true, status: 200, data: { remaining: 1, pagesPerWindow: 5, windowMinutes: 60 } });
    requestPrintMock.mockResolvedValue({ ok: true, status: 200, data: { decision: 'approval', pages: 6, requestId: 'pr_1' } });
    render(<PrintCenter />);
    fireEvent.click(await screen.findByRole('button', { name: 'Ask to print State Capitals' }));
    expect(await screen.findByText('Request sent for approval')).toBeInTheDocument();
  });

  it('a child does NOT see the approvals panel even when requests are pending', async () => {
    profile.currentUser = { id: 'learner2', name: 'learner2', birthyear: 2016 };
    pendingMock.mockResolvedValue({ ok: true, status: 200, data: [{ id: 'pr_1', userId: 'learner3', label: 'Big', pages: 8 }] });
    render(<PrintCenter />);
    await screen.findByText('State Capitals');
    expect(screen.queryByText(/print requests to review/i)).toBeNull();
  });

  it('an adult sees pending approvals and can allow one', async () => {
    profile.currentUser = { id: 'dad', name: 'Papa', birthyear: 1984 };
    pendingMock.mockResolvedValue({ ok: true, status: 200, data: [{ id: 'pr_1', userId: 'learner2', printableId: 'big-worksheet', label: 'Big Worksheet', pages: 8 }] });
    render(<PrintCenter />);
    expect(await screen.findByText(/print requests to review/i)).toBeInTheDocument();
    expect(screen.getByText(/big worksheet/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /approve/i }));
    await waitFor(() => expect(approveMock).toHaveBeenCalledWith('pr_1', 'dad'));
  });

  it('an adult gets a Preview link per pending row, pointed at that printable', async () => {
    profile.currentUser = { id: 'dad', name: 'Papa', birthyear: 1984 };
    pendingMock.mockResolvedValue({
      ok: true, status: 200,
      data: [
        { id: 'pr_1', userId: 'learner2', printableId: 'big-worksheet', label: 'Big Worksheet', pages: 8 },
        { id: 'pr_2', userId: 'learner2', printableId: 'state-capitals', label: 'State Capitals', pages: 2 },
      ],
    });
    render(<PrintCenter />);
    await screen.findByText(/print requests to review/i);
    const requests = screen.getByRole('heading', { name: 'Print requests to review' }).closest('section');
    const links = within(requests).getAllByRole('link', { name: /preview/i });
    expect(links).toHaveLength(2);
    expect(links[0]).toHaveAttribute('href', '/api/v1/school/print/printables/big-worksheet/preview');
    expect(links[0]).toHaveAttribute('target', '_blank');
    expect(links[0]).toHaveAttribute('rel', 'noreferrer');
    expect(links[1]).toHaveAttribute('href', '/api/v1/school/print/printables/state-capitals/preview');
  });
});

it('shows a retryable catalogue error instead of claiming no printables exist', async () => {
  printablesMock.mockResolvedValueOnce({ ok: false, status: 503, data: null });
  render(<PrintCenter />);
  expect(await screen.findByRole('alert')).toHaveTextContent(/couldn.t load/i);
  fireEvent.click(screen.getByRole('button', { name: /try again/i }));
  await waitFor(() => expect(printablesMock).toHaveBeenCalledTimes(2));
});
