import { DataTypes, Model, type Optional } from 'sequelize';
import { sequelize } from '../sequelize.js';
import type { SessionStatus } from '@360/shared';

interface SessionAttributes {
  id: string;
  status: SessionStatus;
}

type SessionCreationAttributes = Optional<SessionAttributes, 'status'>;

export class Session extends Model<SessionAttributes, SessionCreationAttributes> {
  declare id: string;
  declare status: SessionStatus;
  declare readonly createdAt: Date;
  declare readonly updatedAt: Date;
}

Session.init(
  {
    id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
    status: {
      type: DataTypes.ENUM('waiting', 'active', 'ended'),
      defaultValue: 'waiting',
      allowNull: false,
    },
  },
  { sequelize, tableName: 'sessions' }
);
