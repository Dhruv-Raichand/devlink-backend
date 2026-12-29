import Chat, { ChatDocument } from '../models/chat.js';
import { PopulatedUser, ChatParams } from '../types/chat.types.js';
import { Request, Response } from 'express';
import { asyncHandler } from '../utils/asyncHandler.js';
import { ApiError } from '../utils/apiError.js';
import { SendResponse } from '../utils/sendResponse.js';
import validator from 'validator';
import { areConnected } from '../utils/connection.js';

export const recentChat = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const user = req.user;

    if (!user) {
      req.log.warn('Recent chats requested without authenticated user');
      throw new ApiError(401, 'Unauthorized');
    }

    const chats = await Chat.find({
      participants: user._id,
      'messages.0': { $exists: true },
    })
      .populate<{ participants: PopulatedUser[] }>(
        'participants',
        'firstName lastName photoUrl'
      )
      .sort({ updatedAt: -1 })
      .limit(20);

    const data = chats
      .map((chat) => {
        const other = chat.participants.find(
          (p) => p._id.toString() !== user._id.toString()
        );

        if (!other) return null;

        const last = chat.messages[chat.messages.length - 1];

        return {
          userId: other._id,
          firstName: other.firstName,
          lastName: other.lastName,
          photoUrl: other.photoUrl,
          lastMessage: last?.text || '',
          lastMessageAt: last?.createdAt || chat.updatedAt,
        };
      })
      .filter(Boolean);

    req.log.info(
      { userId: user._id, count: data.length },
      'Recent chats retrieved'
    );

    SendResponse(res, 200, 'Recent chats retrieved successfully', data);
  }
);

export const chatWithUser = asyncHandler(
  async (req: Request<ChatParams>, res: Response): Promise<void> => {
    const { targetUserId } = req.params;
    const user = req.user;

    if (!user) {
      req.log.warn('Chat request without authenticated user');
      throw new ApiError(401, 'Unauthorized');
    }

    if (
      !validator.isMongoId(targetUserId) ||
      !(await areConnected(user._id.toString(), targetUserId))
    ) {
      throw new ApiError(403, 'You can only message your connections.');
    }

    let chat: ChatDocument | null = await Chat.findOne({
      participants: { $all: [user._id, targetUserId], $size: 2 },
    }).populate({
      path: 'messages.senderId',
      select: 'firstName lastName photoUrl',
    });

    if (!chat) {
      req.log.info({ userId: user._id, targetUserId }, 'Creating new chat');
      chat = new Chat({
        participants: [user._id, targetUserId],
        messages: [],
      });
      await chat.save();
    }

    req.log.info({ chatId: chat._id, userId: user._id }, 'Chat retrieved');

    SendResponse(res, 200, 'Chat retrieved successfully', chat);
  }
);
