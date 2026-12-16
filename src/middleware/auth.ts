import type { NextFunction, Request, RequestHandler, Response } from "express";
import { fromNodeHeaders } from "better-auth/node";
import { auth, type UserRole } from "../config/auth.js";
import { ApiError } from "../utils/api-error.js";

export type AuthenticatedRequest = Request & {
  authUser?: {
    id: string;
    name: string;
    email: string;
    image?: string | null;
    role: UserRole;
  };
  authSessionId?: string;
};

export const requireAuth: RequestHandler = async (req, _res, next) => {
  try {
    const session = await auth.api.getSession({
      headers: fromNodeHeaders(req.headers),
    });

    if (!session) {
      throw new ApiError(401, "You need to sign in to continue.");
    }

    const typedReq = req as AuthenticatedRequest;
    typedReq.authUser = {
      id: session.user.id,
      name: session.user.name,
      email: session.user.email,
      image: session.user.image ?? null,
      role: (session.user.role ?? "user") as UserRole,
    };
    typedReq.authSessionId = session.session.id;
    next();
  } catch (error) {
    next(error);
  }
};

export function requireRole(...roles: UserRole[]): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction) => {
    const user = (req as AuthenticatedRequest).authUser;

    if (!user) {
      next(new ApiError(401, "You need to sign in to continue."));
      return;
    }

    if (!roles.includes(user.role)) {
      next(new ApiError(403, "You do not have permission to access this resource."));
      return;
    }

    next();
  };
}
