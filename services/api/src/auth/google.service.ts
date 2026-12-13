import { Injectable, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OAuth2Client } from 'google-auth-library';

export interface GoogleProfile {
  sub: string;
  email?: string;
  emailVerified: boolean;
  name?: string;
}

/**
 * Google OIDC ID-token verification. Credentials come from env
 * (GOOGLE_CLIENT_ID); nothing is hardcoded. Without a configured
 * client ID the endpoint returns 503 — live OAuth is NOT claimed
 * verified until real credentials are provisioned and tested.
 */
@Injectable()
export class GoogleAuthService {
  private client?: OAuth2Client;
  constructor(private readonly config: ConfigService) {}

  async verify(idToken: string): Promise<GoogleProfile> {
    const clientId = this.config.get<string>('GOOGLE_CLIENT_ID');
    if (!clientId) throw new ServiceUnavailableException('Google sign-in is not configured');
    this.client ??= new OAuth2Client(clientId);
    let payload;
    try {
      const ticket = await this.client.verifyIdToken({ idToken, audience: clientId });
      payload = ticket.getPayload();
    } catch {
      throw new UnauthorizedException('Invalid Google ID token');
    }
    if (!payload?.sub) throw new UnauthorizedException('Invalid Google ID token');
    return {
      sub: payload.sub,
      email: payload.email?.toLowerCase(),
      emailVerified: payload.email_verified === true,
      name: payload.name,
    };
  }
}
