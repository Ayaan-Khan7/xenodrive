import mongoose from "mongoose";
import dns from "dns";
import { env } from "./env.js";
import File from "../models/File.js";
import FileVersion from "../models/FileVersion.js";
import { logger } from "../utils/logger.js";

// Ensure resilient SRV record resolution across all network providers
if (env.MONGODB_URI.startsWith("mongodb+srv://")) {
  try {
    dns.setServers(["8.8.8.8", "1.1.1.1"]);
  } catch {
    // Ignore if system restricts dns.setServers
  }
}

/**
 * MongoDB connection states mapping
 */
const CONNECTION_STATES = {
  0: "disconnected",
  1: "connected",
  2: "connecting",
  3: "disconnecting",
};

/**
 * Connect to MongoDB Atlas / Local MongoDB
 */
export const connectDB = async () => {
  try {
    const conn = await mongoose.connect(env.MONGODB_URI, {
      serverSelectionTimeoutMS: 5000, // Timeout after 5s instead of hanging
    });

    logger.info(`MongoDB connected: ${conn.connection.host}/${conn.connection.name}`);

    // Drop legacy unique indexes on storage_key: deduplicated files share one stored object
    for (const Model of [File, FileVersion]) {
      try {
        const indexes = await Model.collection.indexes();
        const legacy = indexes.find((idx) => idx.name === "storage_key_1" && idx.unique);
        if (legacy) {
          await Model.collection.dropIndex("storage_key_1");
          await Model.createIndexes();
          logger.info(`Replaced legacy unique storage_key index on ${Model.modelName}`);
        }
      } catch (err) {
        // NamespaceNotFound (26): the collection does not exist yet
        if (err.code !== 26) {
          logger.warn(`Could not check storage_key index on ${Model.modelName}: ${err.message}`);
        }
      }
    }

    return conn;
  } catch (error) {
    logger.error("MongoDB initial connection error:", {
      message: error.message,
      uri: env.MONGODB_URI.replace(/\/\/([^:]+):([^@]+)@/, "//$1:****@"), // Mask credentials in logs
    });
    // Do not crash the server on initial connection failure; allow retry/health monitoring
    return null;
  }
};

// Event listeners for connection monitoring
mongoose.connection.on("connected", () => {
  logger.info("Mongoose connected to MongoDB");
});

mongoose.connection.on("error", (err) => {
  logger.error("Mongoose connection error:", { message: err.message });
});

mongoose.connection.on("disconnected", () => {
  logger.warn("Mongoose disconnected from MongoDB");
});

/**
 * Returns current MongoDB connection diagnostic status
 */
export const getDbStatus = () => {
  const readyState = mongoose.connection.readyState;
  return {
    state: CONNECTION_STATES[readyState] || "unknown",
    isConnected: readyState === 1,
    host: mongoose.connection.host || null,
    name: mongoose.connection.name || null,
  };
};

/**
 * Graceful database disconnect
 */
export const disconnectDB = async () => {
  try {
    await mongoose.connection.close();
    logger.info("MongoDB connection closed through app termination");
  } catch (error) {
    logger.error("Error closing MongoDB connection:", { message: error.message });
  }
};

