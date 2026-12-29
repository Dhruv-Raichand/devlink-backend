import ConnectionModel from '../models/connection.js';

export const areConnected = async (a: string, b: string): Promise<boolean> =>
  Boolean(
    await ConnectionModel.exists({
      status: 'accepted',
      $or: [
        { fromUserId: a, toUserId: b },
        { fromUserId: b, toUserId: a },
      ],
    })
  );
