import { DataTypes, Model, type Optional } from 'sequelize';
import { sequelize } from '../sequelize.js';
import type { DeviceRole } from '@360/shared';

type DeviceRoleField = Extract<DeviceRole, 'primary' | 'secondary'>;

interface DeviceAttributes {
  id: string;
  sessionId: string;
  role: DeviceRoleField;
  socketId: string;
  connectedAt: Date;
  disconnectedAt: Date | null;
}

type DeviceCreationAttributes = Optional<
  DeviceAttributes,
  'id' | 'connectedAt' | 'disconnectedAt'
>;

export class Device extends Model<DeviceAttributes, DeviceCreationAttributes> {
  declare id: string;
  declare sessionId: string;
  declare role: DeviceRoleField;
  declare socketId: string;
  declare connectedAt: Date;
  declare disconnectedAt: Date | null;
}

Device.init(
  {
    id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
    sessionId: { type: DataTypes.UUID, allowNull: false },
    role: { type: DataTypes.ENUM('primary', 'secondary'), allowNull: false },
    socketId: { type: DataTypes.STRING(100), allowNull: false },
    connectedAt: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
    disconnectedAt: { type: DataTypes.DATE, allowNull: true, defaultValue: null },
  },
  { sequelize, tableName: 'devices' }
);
