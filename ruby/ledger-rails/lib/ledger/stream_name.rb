# frozen_string_literal: true

module Ledger
  # Stream names follow Message DB: `<category>-<id>`. A category can have types after a colon:
  # `account:command-123`. The cardinal ID is the part of the ID before the first `+`.
  module StreamName
    module_function

    # A type after a category that has types joins with `+`: `account:command+position-1`.
    def build(category, id, type: nil)
      category = category.to_s
      category = "#{category}#{category.include?(':') ? '+' : ':'}#{type}" if type
      "#{category}-#{id}"
    end

    def category(stream_name) = stream_name.to_s.split("-", 2).first

    def id(stream_name) = stream_name.to_s.split("-", 2)[1]

    def cardinal_id(stream_name) = id(stream_name)&.split("+", 2)&.first

    # The category with no types: `account:command` gives `account`.
    def entity_category(category) = category.to_s.split(":", 2).first

    def command_stream(category, id) = build(category, id, type: "command")

    def snapshot_stream(category, id) = build(category, id, type: "snapshot")

    # The stream of the position of a consumer: `account:position-balances`. Each member of a
    # group has its own stream: `account:position-balances+0of2`. A group of one is a consumer
    # with no group.
    def position_stream(category, name, member: 0, size: 1)
      build(category, size > 1 ? "#{name}+#{member}of#{size}" : name, type: "position")
    end

    # The hash_64 function of Message DB: the first 8 bytes of the MD5 of the value, as a signed
    # 64-bit big-endian integer.
    def group_hash(value)
      [Digest::MD5.hexdigest(value.to_s)[0, 16]].pack("H*").unpack1("q>")
    end

    def group_member(stream_name, size) = group_hash(cardinal_id(stream_name)).abs % size
  end
end
