/**
 * The relations offered between two blocks follow the stack on each side, for
 * every language the architecture view offers (never only .NET or Node): the
 * MongoDB and Redis libraries, the messaging library and the broker's own
 * protocol, how a worker is handed a job, real-time push, storage, notifier
 * and analytics targets, in English and in French.
 */
import { describe, expect, it } from "vitest";
import { protocolsFor } from "./connection-protocols";

const backend = (framework: string) => ({ type: "backend", framework });
const target = (type: string, framework: string) => ({ type, framework });

describe("data stores, per stack", () => {
	it.each([
		["NodeJs", ["Mongoose", "MongoDB Node.js Driver"]],
		["FastApi", ["PyMongo", "Motor"]],
		["Spring", ["Spring Data MongoDB"]],
		["Laravel", ["Laravel MongoDB"]],
		["Rails", ["Mongoid"]],
		["Go", ["MongoDB driver"]],
	])("MongoDB from %s", (framework, expected) => {
		expect(protocolsFor("data", backend(framework), target("database", "MongoDb"), "en")).toEqual(expected);
	});

	it("names the MongoDB driver in French when the stack has no library of its own", () => {
		expect(protocolsFor("data", backend("Go"), target("database", "MongoDb"), "fr")).toEqual(["Pilote MongoDB"]);
	});

	it.each([
		["DotNet", ["RESP (Redis)", "StackExchange.Redis", "IDistributedCache", "HybridCache"]],
		["Django", ["RESP (Redis)", "redis-py"]],
		["Spring", ["RESP (Redis)", "Spring Data Redis", "Lettuce"]],
		["Laravel", ["RESP (Redis)", "Laravel Cache"]],
		["Rails", ["RESP (Redis)", "Rails.cache"]],
		["Go", ["RESP (Redis)"]],
	])("Redis from %s", (framework, expected) => {
		expect(protocolsFor("data", backend(framework), target("database", "Redis"), "en")).toEqual(expected);
	});
});

describe("messaging, per stack and broker", () => {
	const publish = (framework: string, broker: string) =>
		protocolsFor("publish", target("worker", framework), target("broker", broker), "en");

	it.each([
		["DotNet", "AzureServiceBus", ["AMQP 1.0 (Azure Service Bus)", "MassTransit", "Azure.Messaging.ServiceBus", "NServiceBus"]],
		["DotNet", "Nats", ["NATS", "MassTransit", "NServiceBus", "Wolverine"]],
		["Quarkus", "Kafka", ["Kafka protocol", "SmallRye Reactive Messaging"]],
		["Spring", "RabbitMq", ["AMQP 0-9-1", "Spring AMQP", "Spring Cloud Stream"]],
		["Spring", "Sqs", ["AWS SDK (SQS)", "Spring Cloud Stream"]],
		["BullMQ", "RabbitMq", ["AMQP 0-9-1", "BullMQ"]],
		["Sidekiq", "RabbitMq", ["AMQP 0-9-1", "Sidekiq"]],
		["Laravel", "RabbitMq", ["AMQP 0-9-1", "Laravel Queue"]],
		["Symfony", "RabbitMq", ["AMQP 0-9-1", "Symfony Messenger"]],
		["Rails", "RabbitMq", ["AMQP 0-9-1", "Active Job"]],
		["NodeJs", "Kafka", ["Kafka protocol", "KafkaJS"]],
		["NodeJs", "RabbitMq", ["AMQP 0-9-1", "amqplib"]],
		["FastApi", "Kafka", ["Kafka protocol", "aiokafka"]],
		["FastApi", "RabbitMq", ["AMQP 0-9-1", "aio-pika"]],
		["Go", "Other", ["AMQP", "Kafka protocol", "MQTT"]],
	])("%s publishing to %s", (framework, broker, expected) => {
		expect(publish(framework, broker)).toEqual(expected);
	});

	it("adds the transactional outbox for a backend that publishes", () => {
		expect(protocolsFor("publish", backend("Go"), target("broker", "Kafka"), "fr")).toEqual([
			"Protocole Kafka",
			"Outbox transactionnel",
		]);
	});
});

describe("background jobs, per worker", () => {
	const first = (framework: string) => protocolsFor("job", backend("Go"), target("worker", framework), "en")[0];

	it.each([
		["Celery", "Celery task"],
		["BullMQ", "BullMQ job"],
		["Sidekiq", "Sidekiq job"],
		["Temporal", "Temporal workflow"],
		["Spring", "Spring Batch"],
		["FastApi", "Celery task"],
		["NodeJs", "BullMQ job"],
		["Rails", "Sidekiq job"],
		["Laravel", "Laravel Queue"],
		["Go", "Message queue"],
	])("%s is handed %s", (framework, expected) => {
		expect(first(framework)).toBe(expected);
	});
});

describe("real time, storage, notifications and analytics", () => {
	it.each([
		["Laravel", "Laravel Reverb"],
		["Django", "Django Channels"],
		["Spring", "STOMP over WebSocket"],
	])("a browser calling %s is offered %s", (framework, expected) => {
		expect(protocolsFor("api", target("frontend", "React"), backend(framework), "en")).toContain(expected);
	});

	it("names the storage SDK of the target", () => {
		expect(protocolsFor("storage", backend("Go"), target("storage", "LocalDisk"), "fr")).toEqual(["Système de fichiers"]);
		expect(protocolsFor("storage", backend("Go"), target("storage", "AzureBlob"), "en")).toEqual(["Azure Blob SDK"]);
	});

	it.each([
		["SendGrid", ["SendGrid API", "SMTP"]],
		["Twilio", ["Twilio API"]],
		["Smtp", ["SMTP"]],
		["Firebase", ["FCM"]],
	])("notifies through %s", (framework, expected) => {
		expect(protocolsFor("notify", backend("Go"), target("notifier", framework), "en")).toEqual(expected);
	});

	it("sends analytics the way each tool and side expects", () => {
		expect(protocolsFor("analytics", backend("Go"), target("analytics", "PostHog"), "en")[0]).toBe("PostHog SDK");
		expect(protocolsFor("analytics", backend("Go"), target("analytics", "Matomo"), "en")).toEqual(["Matomo Tracking API"]);
		expect(protocolsFor("analytics", target("frontend", "React"), target("analytics", "GoogleAnalytics"), "en")).toEqual(["GA4 (gtag.js)"]);
		expect(protocolsFor("analytics", backend("Go"), target("analytics", "GoogleAnalytics"), "en")).toEqual(["GA4 Measurement Protocol"]);
	});
});
