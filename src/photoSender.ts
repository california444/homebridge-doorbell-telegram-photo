/* eslint-disable @typescript-eslint/no-explicit-any */
import type { Logging, PlatformConfig } from 'homebridge';
import { Api, InputFile } from 'node-telegram-bot-api';
import type { Message } from 'node-telegram-bot-api';
import { Ffmpeg } from './ffmpeg.js';
import DigestClient from 'digest-fetch';

const timeout:number = 5000;

export type Device = {
  name:string,
  hostName:string,
  botId:string,
  chatIds:string[]
}

export function sendPictureToTelegram2(
  data: Buffer,
  chatId:string|number,
  caption:string, tApi: Api): Promise<Message> {

  return tApi.sendPhoto({
    chat_id: chatId,
    photo: new InputFile(data, {
      // Explicitly specify the file name.
      filename: 'photo.jpeg',
      // Explicitly specify the MIME type.
      contentType: 'image/jpeg',
    }),
    caption: caption,
  });
}

export type RequestAuthResponse<TData> = {
  data: TData;
  status: number;
  statusText: string;
  headers: Record<string, string>;
};

export type FetchResponseType = 'arraybuffer' | 'json' | 'text';

export async function fetchWithAuth(
  url: string,
  responseType: FetchResponseType = 'arraybuffer',
): Promise<RequestAuthResponse<any>> {

  let sanitizedUrl = url;
  let urlCreds: [string, string] | undefined;
  try {
    const parsed = new URL(url);
    if (parsed.username && parsed.password) {
      urlCreds = [decodeURIComponent(parsed.username), decodeURIComponent(parsed.password)];
    }
    if (parsed.username || parsed.password) {
      parsed.username = '';
      parsed.password = '';
      sanitizedUrl = parsed.toString();
    }
  } catch {
    // ignore invalid URLs
  }

  const hasCreds = !!urlCreds;

  const requestInit: RequestInit = {
    method: 'GET',
  };

  // Provide a fresh timeout-based AbortSignal for each use of this RequestInit.
  // This avoids sharing a single AbortController across multiple HTTP attempts
  // (for example, digest auth challenge + authenticated request or basic auth fallback).
  Object.defineProperty(requestInit, 'signal', {
    get: () => AbortSignal.timeout(timeout),
  });
  const parseBody = async (response: Response) => {
    if (responseType === 'arraybuffer') {
      const ab = await response.arrayBuffer();
      return Buffer.from(ab);
    }
    if (responseType === 'json') {
      return await response.json();
    }
    return await response.text();
  };

  const toResponse = async (response: Response): Promise<RequestAuthResponse<any>> => {
    const data = await parseBody(response);
    const headers: Record<string, string> = {};
    response.headers.forEach((value, key) => {
      headers[key] = value;
    });

    return {
      data,
      status: response.status,
      statusText: response.statusText,
      headers,
    };
  };

  const runFetch = async (client?: DigestClient): Promise<Response> => {
    if (client) {
      return await client.fetch(sanitizedUrl, requestInit);
    }
    return await fetch(sanitizedUrl, requestInit);
  };

  let response: Response;

  if (hasCreds) {
    const [username, password] = urlCreds!;
    // 1) try Digest first
    response = await runFetch(new DigestClient(username, password));

    // 2) if not successful and server offers Basic, retry with basic mode
    const wwwAuth = response.headers.get('www-authenticate') || '';
    if (!response.ok && response.status === 401 && /\bbasic\b/i.test(wwwAuth)) {
      response = await runFetch(new DigestClient(username, password, { basic: true }));
    }
  } else {
    response = await runFetch();
  }

  const responseLike = await toResponse(response);
  if (!response.ok) {
    const err: any = new Error(`Request failed with status ${response.status}`);
    err.response = responseLike;
    throw err;
  }
  return responseLike;
}

export async function getSnapshot(url: string): Promise<Buffer> {
  const response = await fetchWithAuth(url, 'arraybuffer');
  return response.data as Buffer;
}

/**
 * Takes a snapshot of one camera and sends it to all its Telegram chats.
 * Shared by the HomeKit and the Matter accessory of the camera.
 */
export class PhotoSender {
  private readonly telegramAPI: Api;
  private readonly name: string;
  private readonly url: string;
  private readonly chatIds: string[];
  private readonly locale: string;
  private readonly useFfmpeg: boolean;
  private readonly ffmpeg: Ffmpeg;

  constructor(
    private readonly log: Logging,
    config: PlatformConfig,
    device: Device,
  ) {
    this.name = device.name;
    this.url = device.hostName;
    this.chatIds = device.chatIds || [];
    this.locale = config.locale || 'de-DE';
    this.useFfmpeg = config.useFfmpeg;
    this.ffmpeg = new Ffmpeg(this.log);
    this.telegramAPI = new Api(device.botId, {
      timeoutMs: timeout,
    });

    this.log.debug('The chatIds are: ' + this.chatIds.toString());
  }

  /** Never rejects, errors are only logged. So callers do not have to wait for it. */
  async send(): Promise<void> {
    this.log.info('Doorbell ring received.');
    const timeInfo: string = new Date().toLocaleString(this.locale);
    const caption = `${this.name}  (${timeInfo})`;

    let snapshot: Buffer;
    try {
      snapshot = await this.takeSnapshot();
      this.log.info('Picture received successful!');
    } catch (error: any) {
      this.log.error('No Picture received: ' + this.messageOf(error));
      this.log.debug(error?.stack ?? '');
      return;
    }

    const results = await Promise.allSettled(
      this.chatIds.map((chatId) => sendPictureToTelegram2(snapshot, chatId, caption, this.telegramAPI)),
    );
    results.forEach((result, index) => {
      const chatId = this.chatIds[index];
      if (result.status === 'fulfilled') {
        this.log.info('Picture send to chatId: ' + chatId);
      } else {
        this.log.error('Picture not send to chatId: ' + chatId + ' due to error: ' + this.messageOf(result.reason));
      }
    });
  }

  private takeSnapshot(): Promise<Buffer> {
    if (!this.useFfmpeg) {
      return getSnapshot(this.url);
    }
    if (this.ffmpeg.snapshotPromise) {
      this.log.info('using cached picture...');
      return this.ffmpeg.snapshotPromise;
    }
    this.log.debug('Using ffmpeg to grab the snapshot...');
    return this.ffmpeg.fetchSnapshot(this.url, this.name);
  }

  private messageOf(error: any): string {
    return error?.message ? String(error.message) : String(error);
  }
}
