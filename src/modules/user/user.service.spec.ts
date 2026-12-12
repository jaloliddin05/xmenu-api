import { UserService } from './user.service';

describe('UserService.delete', () => {
  function setup(membership: { role: 'owner' | 'operator' } | null) {
    const tx = {
      user: {
        findUnique: jest.fn(async () => ({ membership })),
        delete: jest.fn(async () => ({ id: 'u1', phone: '+998901234567' })),
      },
    };
    const db = {
      $transaction: jest.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
    };
    return { tx, service: new UserService(db as any, {} as any) };
  }

  it('refuses the owner of a venue with owner_has_organization and deletes nothing', async () => {
    const { tx, service } = setup({ role: 'owner' });
    await expect(service.delete('u1')).rejects.toMatchObject({
      code: 'owner_has_organization',
      status: 409,
    });
    expect(tx.user.delete).not.toHaveBeenCalled();
  });

  it.each([
    ['an operator', { role: 'operator' as const }],
    ['a user of no venue', null],
  ])('deletes %s', async (_name, membership) => {
    const { tx, service } = setup(membership);
    await service.delete('u1');
    expect(tx.user.delete).toHaveBeenCalledWith({ where: { id: 'u1' } });
  });
});
