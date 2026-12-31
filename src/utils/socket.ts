import { Server, Socket } from 'socket.io';
import crypto from 'crypto';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import validator from 'validator';
import Chat from '../models/chat.js';
import User from '../models/user.js';
import { areConnected } from './connection.js';
import { Server as HttpServer } from 'http';
import { logger } from '../logger/logger.js';

const getSecretRoomId = (userId: string, targetUserId: string): string => {
  return crypto
    .createHash('sha256')
    .update([userId, targetUserId].sort().join('_'))
    .digest('hex');
};

export const onlineUsers = new Map<string, string>();
export let io: Server;

const initializeSocket = (server: HttpServer): Server => {
  io = new Server(server, {
    cors: {
      origin: process.env.FRONTEND_URL,
      credentials: true,
    },
  });

  io.engine.use(cookieParser());

  // Identity comes only from the signed access-token cookie, never from the client.
  io.use((socket, next) => {
    try {
      const token = (socket.request as any).cookies?.accessToken;
      const secret = process.env.ACCESS_TOKEN_SECRET_KEY;
      if (!token || !secret) return next(new Error('unauthorized'));
      const { userId } = jwt.verify(token, secret) as { userId?: string };
      if (!userId) return next(new Error('unauthorized'));
      socket.data.userId = userId;
      next();
    } catch {
      next(new Error('unauthorized'));
    }
  });

  const canChat = async (userId: string, targetUserId: unknown) =>
    typeof targetUserId === 'string' &&
    validator.isMongoId(targetUserId) &&
    (await areConnected(userId, targetUserId));

  io.on('connection', (socket: Socket) => {
    const userId: string = socket.data.userId;
    const userRoom = `user:${userId}`;

    socket.join(userRoom);
    onlineUsers.set(userId, userRoom);
    io.emit('userOnline', userId);
    logger.info({ userId, socketId: socket.id }, 'User connected with socket');

    socket.on('register', () => {
      socket.emit('onlineList', Array.from(onlineUsers.keys()));
    });

    socket.on('joinChat', async (payload: any) => {
      try {
        const targetUserId = payload?.targetUserId;
        if (!(await canChat(userId, targetUserId))) {
          socket.emit('chatError', 'You can only message your connections.');
          return;
        }
        socket.join(getSecretRoomId(userId, targetUserId));
      } catch (err) {
        logger.error({ err }, 'Socket join failed');
      }
    });

    socket.on('leaveChat', (payload: any) => {
      if (typeof payload?.targetUserId === 'string') {
        socket.leave(getSecretRoomId(userId, payload.targetUserId));
      }
    });

    socket.on('sendMessage', async (payload: any, ack?: (res: object) => void) => {
      const fail = (error: string) =>
        typeof ack === 'function'
          ? ack({ ok: false, error })
          : socket.emit('chatError', error);
      try {
        const targetUserId = payload?.targetUserId;
        const text = typeof payload?.text === 'string' ? payload.text.trim() : '';
        if (!text || text.length > 2000) {
          fail('Messages must be 1 to 2000 characters.');
          return;
        }
        if (!(await canChat(userId, targetUserId))) {
          fail('You can only message your connections.');
          return;
        }

        const sender = await User.findById(userId).select(
          'firstName lastName photoUrl'
        );
        if (!sender) return;

        let chat = await Chat.findOne({
          participants: { $all: [userId, targetUserId] },
        });
        if (!chat) {
          chat = new Chat({
            participants: [userId, targetUserId],
            messages: [],
          });
        }

        chat.messages.push({ senderId: userId, text } as any);
        await chat.save();

        const savedMessage = chat.messages.at(-1);
        if (!savedMessage) return;

        io.to(getSecretRoomId(userId, targetUserId)).emit('messageReceived', {
          _id: (savedMessage as any)._id,
          senderId: userId,
          receiverId: targetUserId,
          firstName: sender.firstName,
          lastName: sender.lastName,
          photoUrl: sender.photoUrl,
          text,
          createdAt: savedMessage.createdAt,
        });

        if (typeof ack === 'function') ack({ ok: true });

        io.to(`user:${targetUserId}`).emit('newNotification', {
          type: 'message',
          from: sender.firstName,
          text,
          targetUserId: userId,
        });
      } catch (err) {
        logger.error({ err }, 'Socket message failed');
        fail('Message could not be sent.');
      }
    });

    socket.on('disconnect', () => {
      // Another tab of the same user may still be connected.
      if (io.sockets.adapter.rooms.get(userRoom)?.size) return;
      onlineUsers.delete(userId);
      io.emit('userOffline', userId);
      logger.info({ socketId: socket.id }, 'Socket disconnected');
    });
  });

  return io;
};

export const closeSocket = (): Promise<void> => {
  return new Promise((resolve) => {
    if (!io) {
      resolve();
      return;
    }

    io.close(() => {
      logger.info('Socket server closed');
    });
  });
};

export default initializeSocket;
