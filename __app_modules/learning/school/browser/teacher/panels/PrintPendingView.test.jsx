import { describe, expect, it, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import PrintPendingView from "./PrintPendingView.jsx";

vi.mock("../../schoolApi.js", () => ({
  schoolApi: {
    printPending: vi.fn(),
    printApprove: vi.fn(),
    printDeny: vi.fn(),
    printQuota: vi.fn(),
    printablePreviewUrl: (printableId) => `/api/v1/school/print/printables/${printableId}/preview`,
  },
}));
vi.mock("../TeacherProfileContext.jsx", () => ({
  useTeacherProfileOptional: () => ({ currentTeacher: { id: 't1' } }),
  useTeacherProfile: () => ({
    currentTeacher: { id: 'teacher_1', name: 'Teacher One' },
    openPicker: vi.fn(),
    pickerOpen: false,
  }),
}));
import { schoolApi } from "../../schoolApi.js";

describe('PrintPendingView unavailable state', () => {
  beforeEach(() => vi.clearAllMocks());

  it('treats a 404 as quiet unavailable, never an unfixable Retry', async () => {
    schoolApi.printPending.mockResolvedValue({ ok: false, status: 404, data: null });
    render(<PrintPendingView kids={[]} />);
    await waitFor(() => expect(screen.getByText(/aren't enabled on this install/)).toBeTruthy());
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it('a real failure still errors with Retry', async () => {
    schoolApi.printPending.mockResolvedValue({ ok: false, status: 500, data: null });
    render(<PrintPendingView kids={[]} />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy());
  });
});

describe('PrintPendingView — the sheet preview and the requester\'s quota (audit 4.3)', () => {
  const KIDS = [{ id: 'user_2', name: 'User_2' }];

  beforeEach(() => {
    vi.clearAllMocks();
    schoolApi.printQuota.mockResolvedValue({ ok: true, status: 200, data: { pagesInWindow: 14, pagesPerWindow: 5, remaining: 0, windowMinutes: 60 } });
  });

  it('renders a preview link per job, carrying its own printableId', async () => {
    schoolApi.printPending.mockResolvedValue({ ok: true, status: 200, data: [
      { id: 'job-1', userId: 'user_2', printableId: 'printable-a', label: 'Worksheet A', pages: 2, copies: 1 },
      { id: 'job-2', userId: 'user_2', printableId: 'printable-b', label: 'Worksheet B', pages: 3, copies: 1 },
    ] });
    render(<PrintPendingView kids={KIDS} />);
    const links = await screen.findAllByRole('link', { name: 'Preview sheet' });
    expect(links).toHaveLength(2);
    expect(links[0]).toHaveAttribute('href', '/api/v1/school/print/printables/printable-a/preview');
    expect(links[1]).toHaveAttribute('href', '/api/v1/school/print/printables/printable-b/preview');
  });

  it('shows the quota line when the read succeeds, approve/deny present', async () => {
    schoolApi.printPending.mockResolvedValue({ ok: true, status: 200, data: [
      { id: 'job-1', userId: 'user_2', printableId: 'printable-a', label: 'Worksheet A', pages: 2, copies: 1 },
    ] });
    render(<PrintPendingView kids={KIDS} />);
    await waitFor(() => expect(screen.getByText('14 of 5 pages this window')).toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Approve and print' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Deny' })).toBeInTheDocument();
  });

  it('renders nothing for the quota when the read fails — approve/deny keep working', async () => {
    schoolApi.printQuota.mockResolvedValue({ ok: false, status: 500, data: null });
    schoolApi.printPending.mockResolvedValue({ ok: true, status: 200, data: [
      { id: 'job-1', userId: 'user_2', printableId: 'printable-a', label: 'Worksheet A', pages: 2, copies: 1 },
    ] });
    render(<PrintPendingView kids={KIDS} />);
    await screen.findByText('Worksheet A');
    await waitFor(() => expect(schoolApi.printQuota).toHaveBeenCalled());
    expect(screen.queryByText(/pages this window/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Approve and print' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Deny' })).toBeInTheDocument();
  });

  it('keeps focus on the active decision through failure and confirms a successful retry', async () => {
    const job = { id: 'job-1', userId: 'user_2', label: 'Worksheet A', pages: 2 };
    schoolApi.printPending.mockResolvedValue({ ok: true, data: [job] });
    let finish;
    schoolApi.printApprove.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
      .mockResolvedValueOnce({ ok: true });

    render(<PrintPendingView kids={KIDS} />);
    const approve = await screen.findByRole('button', { name: 'Approve and print' });
    approve.focus();
    fireEvent.click(approve);
    expect(approve).toHaveFocus();
    expect(approve).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('button', { name: 'Deny' })).toBeDisabled();
    fireEvent.click(approve);
    expect(schoolApi.printApprove).toHaveBeenCalledTimes(1);

    await act(async () => finish({ ok: false, status: 503 }));
    expect(approve).toHaveFocus();
    expect(approve).toHaveAccessibleName('Retry approval');
    fireEvent.click(approve);
    const confirmed = await screen.findByText('Sent to printer');
    expect(confirmed.parentElement).toHaveFocus();
  });

  it('retains focus while refreshing a stale queue and confirms when decisions are available', async () => {
    const jobs = [
      { id: 'job-1', userId: 'user_2', label: 'Worksheet A', pages: 2 },
      { id: 'job-2', userId: 'user_2', label: 'Worksheet B', pages: 3 },
    ];
    let finishRefresh;
    schoolApi.printPending.mockResolvedValueOnce({ ok: true, data: jobs })
      .mockResolvedValueOnce({ ok: false, status: 503 })
      .mockImplementationOnce(() => new Promise(resolve => { finishRefresh = resolve; }));
    schoolApi.printApprove.mockResolvedValueOnce({ ok: true });

    render(<PrintPendingView kids={KIDS} />);
    fireEvent.click((await screen.findAllByRole('button', { name: 'Approve and print' }))[0]);
    const refresh = await screen.findByRole('button', { name: 'Refresh requests' });
    expect(screen.getByRole('button', { name: 'Approve and print' })).toBeDisabled();
    refresh.focus();
    fireEvent.click(refresh);
    expect(refresh).toHaveFocus();
    expect(refresh).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(refresh);
    expect(schoolApi.printPending).toHaveBeenCalledTimes(3);

    await act(async () => finishRefresh({ ok: true, data: jobs.slice(1) }));
    expect(screen.getByText('Queue refreshed.')).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Approve and print' })).toBeEnabled();
  });

  it('reads quota once per distinct child, even with two of their jobs pending', async () => {
    schoolApi.printPending.mockResolvedValue({ ok: true, status: 200, data: [
      { id: 'job-1', userId: 'user_2', printableId: 'printable-a', label: 'Worksheet A', pages: 2, copies: 1 },
      { id: 'job-2', userId: 'user_2', printableId: 'printable-b', label: 'Worksheet B', pages: 3, copies: 1 },
    ] });
    render(<PrintPendingView kids={KIDS} />);
    await waitFor(() => expect(screen.getAllByText('14 of 5 pages this window')).toHaveLength(2));
    expect(schoolApi.printQuota).toHaveBeenCalledTimes(1);
    expect(schoolApi.printQuota).toHaveBeenCalledWith('user_2');
  });
});
