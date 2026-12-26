import { hash } from 'bcryptjs';
import { AuthService } from './auth.service';

it('explains a blocked account only after password verification', async () => {
  const service: any = Object.create(AuthService.prototype);
  const tenant = {
    role: 'tenant',
    isBlocked: true,
    password: await hash('sample-password', 4),
  };
  service.userModel = { findOne: () => ({ select: async () => tenant }) };
  const login = (password: string) =>
    service.login({ login: 'tenant@example.org', password });
  await expect(login('wrong')).rejects.toThrow('Неверный логин или пароль');
  await expect(login('sample-password')).rejects.toThrow(
    'Обратитесь к администратору бизнес-центра',
  );
});
