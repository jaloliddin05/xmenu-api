import { Injectable, Logger } from '@nestjs/common';
import OpenAI from 'openai';
import { PrismaService } from '../_prisma/prisma.service';
import { TranslationBudgetService } from './translation-budget.service';
import { TRANSLATION_MAX_TOKENS } from './translation.limits';
import {
  AppException,
  platformMisconfigured,
} from 'src/infra/errors/app-exception';

@Injectable()
export class TranslationService {
  private readonly logger = new Logger(TranslationService.name);
  // Created on first use: the API must start without OPENAI_API_KEY (translation is optional).
  private openai?: OpenAI;

  constructor(
    private readonly prismaService: PrismaService,
    private readonly budget: TranslationBudgetService,
  ) {}

  private client(): OpenAI {
    const apiKey = process.env.OPENAI_API_KEY?.trim();
    if (!apiKey) {
      throw platformMisconfigured('translation', 'OPENAI_API_KEY is not set');
    }
    this.openai ??= new OpenAI({ apiKey });
    return this.openai;
  }

  async translate(
    text: string,
    promptName: string,
    organizationId: string,
  ): Promise<unknown> {
    const openai = this.client();
    const prompt = await this.prismaService.translation_prompt.findFirst({
      where: { title: promptName },
    });
    // An unknown prompt never reaches the model and costs nothing
    if (!prompt)
      throw new AppException('validation_error', {
        fields: [
          {
            field: 'promptName',
            code: 'unknown_prompt',
            message: 'Unknown prompt name',
          },
        ],
      });
    await this.budget.consume(organizationId);

    let response: OpenAI.Chat.Completions.ChatCompletion;
    try {
      response = await openai.chat.completions.create({
        model: 'gpt-4o-mini',
        messages: [
          { role: 'system', content: 'Ты переводчик меню для ресторана.' },
          {
            role: 'user',
            content: prompt.context + '  ' + text,
          },
        ],
        temperature: 0.2,
        max_tokens: TRANSLATION_MAX_TOKENS,
      });
    } catch (e) {
      this.logger.error(`OpenAI request failed: ${(e as Error).message}`);
      throw new AppException('translation_failed', {
        message: 'Translation service unavailable',
      });
    }

    const content = response.choices[0]?.message?.content ?? '';

    try {
      return JSON.parse(this.clearJson(content));
    } catch {
      this.logger.error('Invalid GPT response (not JSON)');
      throw new AppException('translation_failed', {
        message: 'Invalid translation response',
      });
    }
  }

  clearJson = (str: string): string => {
    return str
      .replace(/```json/gi, '')
      .replace(/```/g, '')
      .trim();
  };
}
