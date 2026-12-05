import { DataTypes, Model, type Optional } from 'sequelize';
import { sequelize } from '../sequelize.js';

interface SessionEventAttributes {
  id: number;
  sessionId: string;
  eventType: string;
  payload: Record<string, unknown> | null;
}

type SessionEventCreationAttributes = Optional<SessionEventAttributes, 'id' | 'payload'>;

export class SessionEvent extends Model<SessionEventAttributes, SessionEventCreationAttributes> {
  declare id: number;
  declare sessionId: string;
  declare eventType: string;
  declare payload: Record<string, unknown> | null;
  declare readonly createdAt: Date;

  getPayload(): unknown {
    return this.payload;
  }
}

SessionEvent.init(
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    sessionId: { type: DataTypes.UUID, allowNull: false },
    eventType: { type: DataTypes.STRING(50), allowNull: false },
    // Native JSON column (MySQL 8; was TEXT + manual JSON.stringify/parse for
    // MySQL 5.1, which predates JSON columns — added in 5.7). Sequelize
    // serializes/deserializes automatically now.
    payload: { type: DataTypes.JSON, allowNull: true, defaultValue: null },
  },
  { sequelize, tableName: 'session_events', updatedAt: false }
);
