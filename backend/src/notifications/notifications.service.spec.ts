import { Types } from 'mongoose';
import * as webPush from 'web-push';
import { NotificationsService } from './notifications.service';

jest.mock('web-push', () => ({ sendNotification: jest.fn() }));

it('sends a closure push only to the requester and removes expired subscriptions', async () => {
  const id = new Types.ObjectId();
  const model = (rows: unknown[]) => ({
    find: jest.fn().mockReturnThis(),
    select: jest.fn().mockReturnThis(),
    lean: async () => rows,
    deleteOne: jest.fn(),
  });
  const users = model([{ _id: id }]);
  const subscriptions = model([
    { _id: 1, endpoint: 'https://example.org/1' },
    { _id: 2, endpoint: 'https://example.org/2' },
  ]);
  const service = new NotificationsService(
    subscriptions as any,
    model([]) as any,
    users as any,
    {} as any,
    {} as any,
  );
  Object.assign(service, { enabled: true });
  const send = jest.mocked(webPush.sendNotification);
  send
    .mockResolvedValueOnce({} as any)
    .mockRejectedValueOnce({ statusCode: 410 });
  await service.notifyRequestClosed(String(id), 123, true);
  expect(users.find).toHaveBeenCalledWith({
    $or: [{ _id: id }],
    isActive: true,
    isBlocked: { $ne: true },
  });
  expect(subscriptions.find).toHaveBeenCalledWith({ userId: { $in: [id] } });
  expect(send).toHaveBeenCalledTimes(2);
  expect(JSON.parse(String(send.mock.calls[0][1]))).toMatchObject({
    url: '/requests?id=123',
    title: 'Обращение №123 закрыто',
  });
  expect(subscriptions.deleteOne).toHaveBeenCalledWith({ _id: 2 });
});
