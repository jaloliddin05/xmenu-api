import { HttpException } from '@nestjs/common';
import { TranslationService } from './translation.service';

describe('TranslationService without OPENAI_API_KEY', () => {
  const saved = process.env.OPENAI_API_KEY;
  beforeEach(() => delete process.env.OPENAI_API_KEY);
  afterAll(() => {
    if (saved === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = saved;
  });

  it('is constructed without a key, so the API starts', () => {
    expect(
      () => new TranslationService({} as never, {} as never),
    ).not.toThrow();
  });

  it('answers 503 platform_misconfigured translation and never touches the database', async () => {
    const findFirst = jest.fn();
    const service = new TranslationService(
      { translation_prompt: { findFirst } } as never,
      {} as never,
    );
    const err = await service
      .translate('Плов', 'dish', 'org-1')
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpException);
    expect((err as HttpException).getStatus()).toBe(503);
    expect(err).toMatchObject({
      code: 'platform_misconfigured',
      details: { feature: 'translation' },
    });
    expect(findFirst).not.toHaveBeenCalled();
  });

  it('treats a blank key as missing', async () => {
    process.env.OPENAI_API_KEY = '   ';
    const service = new TranslationService({} as never, {} as never);
    await expect(service.translate('x', 'dish', 'org-1')).rejects.toMatchObject(
      {
        status: 503,
      },
    );
  });
});

describe('TranslationService with a key (audit B-04)', () => {
  const saved = process.env.OPENAI_API_KEY;
  beforeEach(() => (process.env.OPENAI_API_KEY = 'sk-test'));
  afterAll(() => {
    if (saved === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = saved;
  });

  function setup(prompt: { context: string } | null) {
    const create = jest.fn(async () => ({
      choices: [{ message: { content: '{"ru":"Плов"}' } }],
    }));
    const budget = { consume: jest.fn(async () => undefined) };
    const service = new TranslationService(
      {
        translation_prompt: { findFirst: jest.fn(async () => prompt) },
      } as never,
      budget as never,
    );
    (service as unknown as { openai: unknown }).openai = {
      chat: { completions: { create } },
    };
    return { service, create, budget };
  }

  it('an unknown promptName is 400 validation_error on promptName; no model call, no budget spent', async () => {
    const { service, create, budget } = setup(null);
    await expect(
      service.translate('Плов', 'nope', 'org-1'),
    ).rejects.toMatchObject({
      code: 'validation_error',
      status: 400,
      fields: [expect.objectContaining({ field: 'promptName' })],
    });
    expect(create).not.toHaveBeenCalled();
    expect(budget.consume).not.toHaveBeenCalled();
  });

  it('spends the budget of the venue and limits the answer to 1500 tokens', async () => {
    const { service, create, budget } = setup({ context: 'Translate:' });
    await expect(service.translate('Плов', 'dish', 'org-1')).resolves.toEqual({
      ru: 'Плов',
    });
    expect(budget.consume).toHaveBeenCalledWith('org-1');
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ max_tokens: 1500 }),
    );
  });

  it('over the budget the model is not called', async () => {
    const { service, create, budget } = setup({ context: 'x' });
    budget.consume.mockRejectedValue(new Error('limit'));
    await expect(service.translate('a', 'dish', 'org-1')).rejects.toThrow(
      'limit',
    );
    expect(create).not.toHaveBeenCalled();
  });
});
