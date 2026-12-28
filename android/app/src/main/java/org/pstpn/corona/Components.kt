package org.pstpn.corona

import androidx.compose.animation.*
import androidx.compose.animation.core.*
import androidx.compose.foundation.*
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowForward
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.draw.*
import androidx.compose.ui.geometry.*
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.drawscope.*
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.*
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.*

val tones =
    listOf(
        Pearl,
        Color(0xFF9FE8C7),
        Color(0xFF9ED3FF),
        Color(0xFFB5B9FF),
        Color(0xFFFFA59C),
        Color(0xFFFFDD82),
    )
val scheme =
    darkColorScheme(
        primary = Pearl,
        onPrimary = Coal,
        primaryContainer = Color(0xFF343E50),
        onPrimaryContainer = Pearl,
        secondary = Pearl,
        secondaryContainer = Color(0xFF323B49),
        onSecondaryContainer = Pearl,
        surface = Coal,
        onSurface = Snow,
        surfaceContainer = Panel,
        background = Coal,
        onBackground = Snow,
        onSurfaceVariant = Quiet,
        outline = Color(0xFF747C91),
        outlineVariant = Line,
    )

@Composable
fun Brand(showName: Boolean = true) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(9.dp),
    ) {
        Icon(
            painter = androidx.compose.ui.res.painterResource(R.drawable.rays),
            contentDescription = null,
            modifier = Modifier.size(31.dp).scale(1.65f),
            tint = Color.Unspecified,
        )
        if (showName)
            Text(
                "Corona",
                style = MaterialTheme.typography.headlineSmall,
                fontWeight = FontWeight.SemiBold,
                letterSpacing = (-.8).sp,
            )
    }
}

@Composable
fun Face(value: String, id: Long, size: Int = 36) {
    val tint = tones[(id % 6).toInt()]
    Box(
        Modifier.size(size.dp).background(tint.copy(.18f), CircleShape).clearAndSetSemantics {},
        contentAlignment = Alignment.Center,
    ) {
        Text(
            value.trim().split(" ").take(2).map { it.take(1) }.joinToString("").uppercase(),
            color = tint,
            maxLines = 1,
            fontSize = (size * .34).sp,
            fontWeight = FontWeight.Bold,
        )
    }
}

@Composable
internal fun UnreadBadge(count: Int) {
    if (count <= 0) return
    Badge(
        containerColor = Sky,
        contentColor = Coal,
        modifier =
            Modifier.clearAndSetSemantics {
                contentDescription = localCopy("Unread") + " " + count
            },
    ) {
        Text(if (count > 99) "99+" else count.toString())
    }
}

@Composable
internal fun WorkspaceChoice(
    title: String,
    current: Boolean,
    unread: Int,
    accent: Color,
    onPick: () -> Unit,
    leading: @Composable () -> Unit,
) {
    Row(
        Modifier.fillMaxWidth()
            .clip(RoundedCornerShape(CoronaStyle.radiusSmall))
            .background(if (current) accent.copy(.11f) else Color.Transparent)
            .selectable(selected = current, role = Role.Button, onClick = onPick)
            .heightIn(min = CoronaStyle.minimumTarget)
            .padding(horizontal = CoronaStyle.gap, vertical = CoronaStyle.compact),
        horizontalArrangement = Arrangement.spacedBy(CoronaStyle.gap),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        leading()
        Text(
            title,
            Modifier.weight(1f),
            style = MaterialTheme.typography.bodyLarge,
            color = if (current) accent else Snow,
            fontWeight = if (current || unread > 0) FontWeight.SemiBold else FontWeight.Normal,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
        )
        UnreadBadge(unread)
        if (current) Icon(Icons.Outlined.Check, localCopy("Current"), tint = accent)
        else Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, null, tint = Quiet)
    }
}

@Composable
internal fun WorkspaceSearch(
    hint: String,
    query: String,
    onChange: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val focus = LocalFocusManager.current
    OutlinedTextField(
        value = query,
        onValueChange = onChange,
        modifier = modifier.fillMaxWidth().semantics { contentDescription = hint },
        leadingIcon = { Icon(Icons.Outlined.Search, null) },
        placeholder = {
            Text(
                hint,
                modifier = Modifier.clearAndSetSemantics {},
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        },
        trailingIcon =
            if (query.isEmpty()) null
            else {
                {
                    IconButton(onClick = { onChange("") }) {
                        Icon(Icons.Outlined.Close, localCopy("Clear"))
                    }
                }
            },
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search, autoCorrectEnabled = false),
        keyboardActions = KeyboardActions(onSearch = { focus.clearFocus() }),
        singleLine = true,
        shape = RoundedCornerShape(CoronaStyle.radius),
        colors =
            OutlinedTextFieldDefaults.colors(
                unfocusedBorderColor = Line,
                unfocusedContainerColor = Panel,
                focusedContainerColor = Panel,
                focusedLeadingIconColor = MaterialTheme.colorScheme.primary,
            ),
    )
}

@Composable
fun Field(
    label: String,
    value: String,
    change: (String) -> Unit,
    secret: Boolean = false,
    lines: Int = 1,
) {
    OutlinedTextField(
        value,
        change,
        Modifier.fillMaxWidth(),
        label = { Text(label) },
        singleLine = lines == 1,
        maxLines = lines,
        keyboardOptions =
            KeyboardOptions(
                keyboardType = if (secret) KeyboardType.Password else KeyboardType.Text,
                autoCorrectEnabled = false,
            ),
        shape = RoundedCornerShape(CoronaStyle.radius),
        visualTransformation =
            if (secret) PasswordVisualTransformation() else VisualTransformation.None,
    )
}

@Composable
fun Primary(label: String, ready: Boolean = true, tap: () -> Unit) {
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale =
        animateFloatAsState(
            if (pressed) .976f else 1f,
            spring(dampingRatio = .84f, stiffness = 710f),
            label = "Press",
        )
    Button(
        interactionSource = interaction,
        onClick = tap,
        enabled = ready,
        shape = RoundedCornerShape(CoronaStyle.radius),
        modifier =
            Modifier.fillMaxWidth().heightIn(min = 52.dp).graphicsLayer {
                scaleX = scale.value
                scaleY = scale.value
            },
    ) {
        Text(label, fontWeight = FontWeight.SemiBold)
        Spacer(Modifier.width(10.dp))
        Icon(Icons.AutoMirrored.Outlined.ArrowForward, null)
    }
}

@Composable
fun AppSymbol(tab: Destination, tint: Color = tab.accent) {
    if (tab == Destination.Calls) {
        Icon(Icons.Outlined.Phone, null, tint = tint)
        return
    }
    Canvas(Modifier.size(24.dp)) {
        val ratio = size.width / 24
        val stroke = Stroke(width = 1.8f * ratio, cap = StrokeCap.Round, join = StrokeJoin.Round)
        fun p(x: Int, y: Int) = Offset(x * ratio, y * ratio)
        fun ln(x: Int, y: Int, u: Int, v: Int) =
            drawLine(tint, p(x, y), p(u, v), 1.8f * ratio, StrokeCap.Round)
        fun box(x: Int, y: Int, w: Int, h: Int) =
            drawRoundRect(
                tint,
                p(x, y),
                Size(w * ratio, h * ratio),
                CornerRadius(3 * ratio),
                style = stroke,
            )
        when (tab) {
            Destination.Spaces ->
                for (x in listOf(9, 15)) rotate(32f, p(x, 12)) {
                    drawOval(tint, p(x - 6, 3), Size(12 * ratio, 18 * ratio), style = stroke)
                }
            Destination.Chat -> {
                box(3, 4, 18, 15)
                ln(6, 19, 5, 22)
                ln(5, 22, 10, 19)
                ln(8, 10, 16, 10)
                ln(8, 14, 13, 14)
            }
            Destination.Drive -> {
                box(2, 7, 20, 13)
                ln(3, 11, 21, 11)
                ln(3, 8, 4, 4)
                ln(4, 4, 10, 4)
                ln(10, 4, 13, 7)
            }
            else -> {
                box(3, 5, 18, 16)
                ln(4, 10, 20, 10)
                ln(8, 3, 8, 7)
                ln(16, 3, 16, 7)
                ln(9, 15, 12, 15)
            }
        }
    }
}
