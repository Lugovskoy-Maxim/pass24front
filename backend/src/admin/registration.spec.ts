import { Types } from 'mongoose';
import { AdminService } from './admin.service';
import { validate } from 'class-validator';
import { RegisterDto } from '../auth/dto/register.dto';

describe('Tenant onboarding', () => {
  it('accepts registration without a company name', async () => {
    const dto = Object.assign(new RegisterDto(), {
      email: 'tenant@example.ru',
      verificationChannel: 'email',
      firstName: 'Анна',
      lastName: 'Лаврова',
      password: 'Example123',
      passwordConfirm: 'Example123',
    });
    expect(await validate(dto)).toEqual([]);
  });
  it.each([undefined, 'invalid', new Types.ObjectId().toString()])(
    'keeps tenant inactive without a valid office (%s)',
    async (officeId) => {
      const user = {
        _id: new Types.ObjectId(),
        role: 'tenant',
        isActive: false,
        save: jest.fn(),
      };
      const service: AdminService = Object.assign(
        Object.create(AdminService.prototype),
        {
          userModel: { findById: jest.fn().mockResolvedValue(user) },
          officeModel: { exists: jest.fn().mockResolvedValue(null) },
        },
      );
      await expect(
        service.approveRegistration(String(user._id), undefined, officeId),
      ).rejects.toThrow('помещение');
      expect(user.isActive).toBe(false);
      expect(user.save).not.toHaveBeenCalled();
    },
  );
});
