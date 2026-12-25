import { Request, Response } from 'express';
import * as authService from '../services/auth.service';
import { toUserDTOWithManagement, getUserById } from '../services/user.service';
import { requestMeta } from '../utils/requestMeta';
import { sendSuccess } from '../utils/response';

export async function register(req: Request, res: Response): Promise<void> {
  const user = await authService.registerUser(req.body);
  sendSuccess(res, { user: await toUserDTOWithManagement(user) }, 201);
}

export async function login(req: Request, res: Response): Promise<void> {
  const { email, password } = req.body;
  const { user, tokens } = await authService.login(email, password, requestMeta(req));
  sendSuccess(res, { user: await toUserDTOWithManagement(user), ...tokens });
}

export async function refresh(req: Request, res: Response): Promise<void> {
  const tokens = await authService.refresh(req.body.refreshToken, requestMeta(req));
  sendSuccess(res, tokens);
}

export async function logout(req: Request, res: Response): Promise<void> {
  await authService.logout(req.body.refreshToken);
  sendSuccess(res, { loggedOut: true });
}

export async function me(req: Request, res: Response): Promise<void> {
  const user = await getUserById(req.user!.id);
  sendSuccess(res, { user: await toUserDTOWithManagement(user) });
}
