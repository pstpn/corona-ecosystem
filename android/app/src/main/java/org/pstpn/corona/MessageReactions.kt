package org.pstpn.corona

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Face
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp

internal enum class ReactionSymbol(
    val wire: String,
    val label: String,
    val drawable: Int,
    val tint: Color,
) {
    Heart("❤️", "Heart", R.drawable.reaction_heart, Rose),
    Like("👍", "Like", R.drawable.reaction_like, Sky),
    Laugh("😂", "Laughter", R.drawable.reaction_laugh, Color(0xFFFFD18B)),
    Fire("🔥", "Fire", R.drawable.reaction_fire, Color(0xFFFFAE87)),
    Cheer("🙌", "Applause", R.drawable.reaction_cheer, Iris),
    Done("✅", "Done", R.drawable.reaction_done, Jade);

    companion object {
        fun forWire(emoji: String) = if (emoji == "❤") Heart else entries.find { it.wire == emoji }
    }
}

internal data class Reaction(val user: Long, val emoji: String)

internal fun Obj.reactionSet(): Set<Reaction> =
    list("reactions").mapTo(linkedSetOf()) { Reaction(it.optLong("user"), it.text("emoji")) }

internal fun Set<Reaction>.withSelection(reaction: Reaction, selected: Boolean): Set<Reaction> =
    when {
        (reaction in this) == selected -> this
        selected -> this + reaction
        else -> this - reaction
    }

internal fun Set<Reaction>.marks(account: Long) =
    groupBy { it.emoji }.mapValues { (_, users) ->
        ReactionMark(users.size, users.any { it.user == account })
    }

internal fun ReactionMark.counter(picker: Boolean): String? =
    if (!picker && count > 1) count.toString() else null

// One instance per open room. Reads can arrive from the watch and the
// compatibility path at the same time. Keep only the newest requested state.
internal class ReactionUpdates {
    data class Key(val message: Long, val reaction: Reaction)

    class Write(val key: Key, initial: Boolean) {
        var selected by mutableStateOf(initial)

        // A second tap updates the display immediately. It needs another
        // request only if the first response no longer matches the intent.
        suspend fun deliver(send: suspend (Boolean) -> Unit) {
            do {
                val sent = selected
                send(sent)
            } while (selected != sent)
        }
    }

    private class Read {
        var again = false
    }

    private val writes = mutableStateMapOf<Key, Write>()
    private val reads = mutableMapOf<Long, Read>()
    private val changed = mutableMapOf<Long, Long>()
    var revision = 0L
        private set

    fun busy(id: Long, reaction: Reaction) = Key(id, reaction) in writes

    fun begin(id: Long, reaction: Reaction, selected: Boolean): Write? {
        val key = Key(id, reaction)
        writes[key]?.let {
            it.selected = selected
            return null
        }
        return Write(key, selected).also { writes[key] = it }
    }

    // Keep the server copy intact so a refresh, a failure, or a stale
    // acknowledgement never rolls back another person's reaction.
    fun displayed(id: Long, server: Set<Reaction>): Set<Reaction> {
        if (writes.isEmpty()) return server
        var result = server
        for ((key, write) in writes) {
            if (key.message == id) result = result.withSelection(key.reaction, write.selected)
        }
        return result
    }

    fun finish(write: Write) {
        if (writes[write.key] === write) writes.remove(write.key)
    }

    fun record(id: Long) {
        changed[id] = ++revision
    }

    fun newerThan(id: Long, version: Long) = (changed[id] ?: 0L) > version

    suspend fun refresh(
        id: Long,
        fetch: suspend () -> Set<Reaction>?,
        latest: () -> Set<Reaction>?,
        accept: (Set<Reaction>) -> Unit,
    ) {
        reads[id]?.let {
            it.again = true
            return
        }
        val read = Read()
        reads[id] = read
        try {
            do {
                read.again = false
                val before = revision
                val result = fetch() ?: return
                if (newerThan(id, before)) {
                    if (result != latest()) read.again = true
                } else if (!read.again) accept(result)
            } while (read.again)
        } finally {
            reads.remove(id)
        }
    }
}

@Composable
internal fun Hub.reactionMarks(post: Obj): Map<String, ReactionMark> {
    val updates = history.reactions
    val account = me.id
    val marks by remember(post, updates, account) {
        val server = post.reactionSet()
        derivedStateOf { updates.displayed(post.id, server).marks(account) }
    }
    return marks
}

@Composable
internal fun ReactionButton(
    hub: Hub,
    message: Obj,
    emoji: String,
    mark: ReactionMark,
    effect: ReactionEffect? = null,
    picker: Boolean = false,
) {
    val elapsed = remember(effect, mark) { effect?.let { Animatable(0f) } }
    if (elapsed != null) LaunchedEffect(elapsed) {
        val duration = when (effect) {
            ReactionEffect.Add -> RaysMillis
            ReactionEffect.Remove -> 162
            else -> 156
        }
        elapsed.animateTo(duration.toFloat(), tween(duration, easing = LinearEasing))
    }
    val symbol = ReactionSymbol.forWire(emoji)
    val tint = if (mark.mine) symbol?.tint ?: Sky else Quiet
    val label = symbol?.let { localCopy(it.label) } ?: emoji
    val count = mark.counter(picker)
    val active =
        if (picker) hub.screen == "post" && hub.selected.id == message.id else hub.chatActive
    val available =
        active && hub.online && !hub.paused && hub.navigation.pending == null
    Box(
        Modifier.sizeIn(
                minWidth = CoronaStyle.minimumTarget,
                minHeight = CoronaStyle.minimumTarget,
            )
            .clickable(enabled = available, role = Role.Button) {
                hub.toggleReaction(message, emoji)
            }
            .semantics {
                contentDescription = if (count == null) label else "$label $count"
                selected = mark.mine
            },
        contentAlignment = Alignment.Center,
    ) {
        Row(
            Modifier.clearAndSetSemantics {}.then(
                if (picker) Modifier
                else Modifier.background(tint.copy(alpha = if (mark.mine) .18f else .09f), CircleShape)
                    .padding(horizontal = 10.dp, vertical = 5.dp)
            ),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            val icon = Modifier.size(if (picker) 23.dp else 20.dp)
            val size = when {
                elapsed == null -> icon
                effect == ReactionEffect.Add -> icon.drawWithContent {
                    drawContent()
                    drawRays(center, tint, easeOut.transform(elapsed.value / RaysMillis), small = true)
                }
                effect == ReactionEffect.Remove -> icon.graphicsLayer {
                    scaleX = .86f + .14f * easeOut.transform(elapsed.value / 162f)
                    scaleY = scaleX
                }
                else -> icon
            }
            if (symbol == null) Icon(Icons.Outlined.Face, null, size, tint)
            else Icon(painterResource(symbol.drawable), null, size, tint)
            if (count != null) {
                val down = effect == ReactionEffect.Fewer || effect == ReactionEffect.Remove
                val movement = if (elapsed == null) Modifier else Modifier.graphicsLayer {
                    val remaining = 1f - easeOut.transform((elapsed.value / 156f).coerceAtMost(1f))
                    alpha = 1f - .65f * remaining
                    translationY = 5.dp.toPx() * remaining * if (down) -1f else 1f
                }
                Text(count, movement, color = tint, style = MaterialTheme.typography.labelLarge)
            }
        }
    }
}
